import * as THREE from "three";

/**
 * Procedural stand-in drone, v2 — remodeled to match the approved
 * concept reference: 7-inch class X-frame, olive-drab battery strapped
 * to the top deck, exposed FC/ESC stack, tilted front FPV camera,
 * landing legs under each motor, twin rear whip antennas.
 *
 * Mesh names mirror the explodable GLB spec exactly:
 *   frame, armorTop, armorBottom, battery, cameraUnit,
 *   flightController, escStack, motor0-3, propeller0-3, antenna0-1
 *
 * Each explodable part stores:
 *   userData.basePos  — assembled position (Vector3)
 *   userData.explode  — offset applied at full exploded state (Vector3)
 */

export interface DroneRig {
  /** Outer group — GSAP animates this (position / rotation / scale). */
  rig: THREE.Group;
  /** Inner group — idle hover bob is applied here, additively. */
  drone: THREE.Group;
  parts: Record<string, THREE.Object3D>;
  propellers: THREE.Object3D[];
  explodables: THREE.Object3D[];
  /** Per-frame idle animation (prop spin + hover bob). */
  update: (dt: number, elapsed: number, reducedMotion: boolean) => void;
}

// --- Materials --------------------------------------------------------------
const carbon = new THREE.MeshStandardMaterial({
  color: 0x16191d,
  roughness: 0.45,
  metalness: 0.7,
});
const olive = new THREE.MeshStandardMaterial({
  color: 0x4b5443,
  roughness: 0.75,
  metalness: 0.1,
});
const blackPlastic = new THREE.MeshStandardMaterial({
  color: 0x0c0e10,
  roughness: 0.8,
  metalness: 0.15,
});
const motorMetal = new THREE.MeshStandardMaterial({
  color: 0x1c2024,
  roughness: 0.35,
  metalness: 0.85,
});
const led = new THREE.MeshStandardMaterial({
  color: 0x021207,
  emissive: 0x00ff6a,
  emissiveIntensity: 3.0, // hot enough to trip the bloom threshold
  roughness: 0.4,
});
const lens = new THREE.MeshStandardMaterial({
  color: 0x050505,
  roughness: 0.1,
  metalness: 0.9,
});

function mesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  name: string
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.castShadow = true;
  return m;
}

/** Tag a part as explodable and remember its assembled position. */
function explodable(obj: THREE.Object3D, offset: THREE.Vector3): void {
  obj.userData.basePos = obj.position.clone();
  obj.userData.explode = offset;
}

export function buildPlaceholderDrone(): DroneRig {
  const rig = new THREE.Group();
  rig.name = "droneRig";
  const drone = new THREE.Group();
  drone.name = "drone";
  rig.add(drone);

  const parts: Record<string, THREE.Object3D> = {};
  const propellers: THREE.Object3D[] = [];
  const explodables: THREE.Object3D[] = [];

  const ARM_RADIUS = 0.66; // motor distance from center (1.32 diagonal)

  // --- Frame: bottom plate + 4 long X-arms + standoffs ----------------------
  const frame = new THREE.Group();
  frame.name = "frame";
  frame.add(
    mesh(new THREE.BoxGeometry(0.42, 0.04, 0.3), carbon, "bottomPlate")
  );
  const armEnds: THREE.Vector3[] = [];
  for (let i = 0; i < 4; i++) {
    const angle = Math.PI / 4 + (i * Math.PI) / 2; // 45°, 135°, 225°, 315°
    const arm = mesh(
      new THREE.BoxGeometry(0.66, 0.035, 0.07),
      carbon,
      `arm${i}`
    );
    arm.rotation.y = angle;
    arm.position.set(Math.cos(angle) * 0.36, 0, -Math.sin(angle) * 0.36);
    frame.add(arm);
    armEnds.push(
      new THREE.Vector3(
        Math.cos(angle) * ARM_RADIUS,
        0.045,
        -Math.sin(angle) * ARM_RADIUS
      )
    );
  }
  // Standoff posts between plates
  for (const [sx, sz] of [
    [-0.15, -0.1],
    [0.15, -0.1],
    [-0.15, 0.1],
    [0.15, 0.1],
  ]) {
    const post = mesh(
      new THREE.CylinderGeometry(0.009, 0.009, 0.09, 8),
      blackPlastic,
      "standoff"
    );
    post.position.set(sx, 0.065, sz);
    frame.add(post);
  }
  drone.add(frame);
  parts.frame = frame;

  // --- Top deck plate (rig contract: armorTop) ------------------------------
  const armorTop = mesh(
    new THREE.BoxGeometry(0.38, 0.03, 0.26),
    carbon,
    "armorTop"
  );
  armorTop.position.y = 0.11;
  explodable(armorTop, new THREE.Vector3(0, 0.7, 0));
  drone.add(armorTop);
  parts.armorTop = armorTop;

  // --- Bottom skid plate (rig contract: armorBottom) ------------------------
  const armorBottom = mesh(
    new THREE.BoxGeometry(0.44, 0.02, 0.32),
    blackPlastic,
    "armorBottom"
  );
  armorBottom.position.y = -0.04;
  explodable(armorBottom, new THREE.Vector3(0, -0.5, 0));
  drone.add(armorBottom);
  parts.armorBottom = armorBottom;

  // --- Olive-drab battery strapped to top deck ------------------------------
  const battery = new THREE.Group();
  battery.name = "battery";
  battery.add(
    mesh(new THREE.BoxGeometry(0.24, 0.1, 0.38), olive, "batteryBody")
  );
  for (const bz of [-0.1, 0.1]) {
    const strap = mesh(
      new THREE.BoxGeometry(0.255, 0.108, 0.035),
      blackPlastic,
      "batteryStrap"
    );
    strap.position.z = bz;
    battery.add(strap);
  }
  const battLed = mesh(
    new THREE.BoxGeometry(0.05, 0.02, 0.015),
    led,
    "batteryLed"
  );
  battLed.position.set(0, 0.02, 0.195);
  battery.add(battLed);
  battery.position.set(0, 0.18, 0.02);
  explodable(battery, new THREE.Vector3(0, 0.55, 0.55));
  drone.add(battery);
  parts.battery = battery;

  // --- Flight controller (top-front, exposed) -------------------------------
  const flightController = mesh(
    new THREE.BoxGeometry(0.14, 0.02, 0.12),
    led,
    "flightController"
  );
  flightController.position.set(0, 0.135, -0.16);
  explodable(flightController, new THREE.Vector3(0, 0.4, -0.18));
  drone.add(flightController);
  parts.flightController = flightController;

  // --- ESC stack (between the plates) ----------------------------------------
  const escStack = mesh(
    new THREE.BoxGeometry(0.15, 0.045, 0.15),
    blackPlastic,
    "escStack"
  );
  escStack.position.y = 0.055;
  explodable(escStack, new THREE.Vector3(0, 0.22, 0.12));
  drone.add(escStack);
  parts.escStack = escStack;

  // --- FPV camera, tilted up, front = -Z -------------------------------------
  const cameraUnit = new THREE.Group();
  cameraUnit.name = "cameraUnit";
  cameraUnit.add(
    mesh(new THREE.BoxGeometry(0.1, 0.1, 0.08), blackPlastic, "camBody")
  );
  const camLens = mesh(
    new THREE.CylinderGeometry(0.032, 0.038, 0.04, 20),
    lens,
    "camLens"
  );
  camLens.rotation.x = Math.PI / 2;
  camLens.position.z = -0.055;
  cameraUnit.add(camLens);
  cameraUnit.position.set(0, 0.03, -0.21);
  cameraUnit.rotation.x = -0.42; // aggressive FPV uptilt
  explodable(cameraUnit, new THREE.Vector3(0, 0.05, -0.7));
  drone.add(cameraUnit);
  parts.cameraUnit = cameraUnit;

  // --- Motors + landing legs + propellers at each arm end ---------------------
  armEnds.forEach((end, i) => {
    const motor = new THREE.Group();
    motor.name = `motor${i}`;
    const bell = mesh(
      new THREE.CylinderGeometry(0.05, 0.055, 0.055, 18),
      motorMetal,
      `motorBell${i}`
    );
    motor.add(bell);
    const shaft = mesh(
      new THREE.CylinderGeometry(0.008, 0.008, 0.03, 8),
      motorMetal,
      `motorShaft${i}`
    );
    shaft.position.y = 0.04;
    motor.add(shaft);
    // Landing leg: strut + foot, parented to the motor so it explodes with it
    const strut = mesh(
      new THREE.CylinderGeometry(0.011, 0.011, 0.16, 8),
      blackPlastic,
      `legStrut${i}`
    );
    strut.position.y = -0.11;
    motor.add(strut);
    const foot = mesh(
      new THREE.BoxGeometry(0.1, 0.015, 0.04),
      blackPlastic,
      `legFoot${i}`
    );
    foot.position.y = -0.19;
    foot.rotation.y = Math.PI / 4 + (i * Math.PI) / 2;
    motor.add(foot);

    motor.position.copy(end);
    const outward = end.clone().setY(0).normalize().multiplyScalar(0.5);
    outward.y = 0.06;
    explodable(motor, outward);
    drone.add(motor);
    parts[`motor${i}`] = motor;

    const prop = new THREE.Group();
    prop.name = `propeller${i}`;
    const blade1 = mesh(
      new THREE.BoxGeometry(0.34, 0.007, 0.032),
      blackPlastic,
      `blade${i}a`
    );
    const blade2 = blade1.clone();
    blade2.name = `blade${i}b`;
    blade2.rotation.y = Math.PI / 2;
    prop.add(blade1, blade2);
    prop.position.copy(end).add(new THREE.Vector3(0, 0.06, 0));
    const propOut = outward.clone().multiplyScalar(1.2);
    propOut.y = 0.3;
    explodable(prop, propOut);
    drone.add(prop);
    parts[`propeller${i}`] = prop;
    propellers.push(prop);
  });

  // --- Twin rear whip antennas with glowing tips ------------------------------
  for (let i = 0; i < 2; i++) {
    const antenna = mesh(
      new THREE.CylinderGeometry(0.007, 0.007, 0.34, 8),
      blackPlastic,
      `antenna${i}`
    );
    const tip = mesh(new THREE.SphereGeometry(0.016, 10, 10), led, `antennaTip${i}`);
    tip.position.y = 0.17;
    antenna.add(tip);
    antenna.position.set(i === 0 ? -0.07 : 0.07, 0.3, 0.17);
    antenna.rotation.x = 0.15; // slight rearward rake, near-vertical
    explodable(
      antenna,
      new THREE.Vector3(i === 0 ? -0.2 : 0.2, 0.4, 0.35)
    );
    drone.add(antenna);
    parts[`antenna${i}`] = antenna;
  }

  // Collect explodables
  drone.children.forEach((child) => {
    if (child.userData.explode) explodables.push(child);
  });

  // Rig starts hidden in darkness; Section 1 reveals it
  rig.position.set(0, 0.6, 0);

  const update = (
    dt: number,
    elapsed: number,
    reducedMotion: boolean
  ): void => {
    // Prop spin — always on, it sells the machine
    const spin = reducedMotion ? dt * 4 : dt * 40;
    for (const p of propellers) p.rotation.y += spin;
    // Idle hover bob on the inner group so GSAP owns the outer rig
    if (!reducedMotion) {
      drone.position.y = Math.sin(elapsed * 2.1) * 0.04;
      drone.rotation.z = Math.sin(elapsed * 1.3) * 0.015;
    }
  };

  return { rig, drone, parts, propellers, explodables, update };
}
