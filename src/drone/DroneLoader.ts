import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import type { DroneRig } from "./PlaceholderDrone";

/**
 * Swap-in path for the production GLB (from Meshy / Tripo3D / Blender).
 *
 * Contract: the GLB's child objects must be named to match the placeholder —
 *   frame, armorTop, armorBottom, battery, cameraUnit, flightController,
 *   escStack, motor0-3, propeller0-3, antenna0-1
 *
 * Anything matching gets wired into the same rig structure the scroll
 * choreography already animates. Unmatched children still render; they just
 * won't explode.
 *
 * Usage in main.ts (replace buildPlaceholderDrone()):
 *   const droneRig = await loadDroneGLB("/models/drone.glb", explodeMap, onProgress);
 */

/** Explode offsets to apply to the loaded GLB, keyed by node name. */
export type ExplodeMap = Record<string, THREE.Vector3>;

export const DEFAULT_EXPLODE_MAP: ExplodeMap = {
  armorTop: new THREE.Vector3(0, 0.85, 0),
  armorBottom: new THREE.Vector3(0, -0.65, 0),
  battery: new THREE.Vector3(0, -0.18, 0.85),
  cameraUnit: new THREE.Vector3(0, 0.12, -0.75),
  flightController: new THREE.Vector3(0, 0.55, 0),
  escStack: new THREE.Vector3(0, 0.28, 0),
};

export async function loadDroneGLB(
  url: string,
  explodeMap: ExplodeMap = DEFAULT_EXPLODE_MAP,
  onProgress?: (fraction: number) => void
): Promise<DroneRig> {
  const draco = new DRACOLoader();
  draco.setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);

  const gltf = await loader.loadAsync(url, (e) => {
    if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
  });

  const rig = new THREE.Group();
  rig.name = "droneRig";
  const drone = gltf.scene;
  drone.name = "drone";
  rig.add(drone);
  rig.position.set(0, 0.6, 0);

  const parts: Record<string, THREE.Object3D> = {};
  const propellers: THREE.Object3D[] = [];
  const explodables: THREE.Object3D[] = [];

  drone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
    }
    if (!obj.name) return;
    parts[obj.name] = obj;
    if (/^propeller\d$/.test(obj.name)) propellers.push(obj);

    // Motor explode offsets are radial — compute from position
    if (/^motor\d$/.test(obj.name) || /^propeller\d$/.test(obj.name)) {
      const outward = obj.position.clone().setY(0).normalize().multiplyScalar(0.55);
      outward.y = /^prop/.test(obj.name) ? 0.3 : 0.08;
      obj.userData.basePos = obj.position.clone();
      obj.userData.explode = outward;
      explodables.push(obj);
    } else if (explodeMap[obj.name]) {
      obj.userData.basePos = obj.position.clone();
      obj.userData.explode = explodeMap[obj.name].clone();
      explodables.push(obj);
    }
  });

  const update = (dt: number, elapsed: number, reducedMotion: boolean): void => {
    const spin = reducedMotion ? dt * 4 : dt * 40;
    for (const p of propellers) p.rotation.y += spin;
    if (!reducedMotion) {
      drone.position.y = Math.sin(elapsed * 2.1) * 0.04;
      drone.rotation.z = Math.sin(elapsed * 1.3) * 0.015;
    }
  };

  return { rig, drone, parts, propellers, explodables, update };
}
