import * as THREE from "three";
import type { SceneManager } from "../core/SceneManager";
import type { DroneRig } from "../drone/PlaceholderDrone";
import { Autopilot, type SimSnapshot, type AutopilotMode } from "./Autopilot";

/**
 * MISSION MODE — playable simulator triggered by the final CTA.
 *
 * Controls:
 *   W/A/S/D ........ maneuver (relative to heading)
 *   ← / → .......... yaw (mouse offset from screen center also yaws)
 *   R / F .......... climb / descend
 *   SPACE / CLICK .. fire
 *   T .............. toggle AI AUTOPILOT (links to Python brain if running)
 *   ESC ............ abort to landing page
 *
 * The arena holds HOSTILE drones (red emitters, converge and return fire)
 * and FRIENDLY drones (green beacons, wander, never fire). Friendly fire
 * costs -300 and a BLUE ON BLUE warning. The autopilot must classify
 * contacts from noisy sensor features — it is never given the labels.
 */

type Kind = "hostile" | "friendly";

interface Contact {
  id: number;
  kind: Kind;
  group: THREE.Group;
  alive: boolean;
  fireCooldown: number;
  bobPhase: number;
  hue: number; // noisy emitter hue (sensor feature)
  rf: number;  // noisy RF signature (sensor feature)
  vel: THREE.Vector3;
  prevPos: THREE.Vector3;
  waypoint: THREE.Vector3; // friendlies only
}

interface Bolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  hostile: boolean;
}

interface Debris {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
}

const HOSTILE_COUNT = 6;
const FRIENDLY_COUNT = 2;
const ARENA_XZ = 11;
const ARENA_Y_MAX = 5;

// Shared resources
const boltGeo = new THREE.SphereGeometry(0.05, 8, 8);
const playerBoltMat = new THREE.MeshStandardMaterial({
  color: 0x021207,
  emissive: 0x00ff6a,
  emissiveIntensity: 4,
});
const hostileBoltMat = new THREE.MeshStandardMaterial({
  color: 0x140202,
  emissive: 0xff2233,
  emissiveIntensity: 4,
});
const debrisGeo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
const debrisMat = new THREE.MeshStandardMaterial({
  color: 0x16191d,
  roughness: 0.6,
  metalness: 0.5,
});
const flashGeo = new THREE.SphereGeometry(0.3, 12, 12);

export class Simulator {
  private active = false;
  private over = false;

  private readonly contacts: Contact[] = [];
  private bolts: Bolt[] = [];
  private debris: Debris[] = [];
  private readonly keys = new Set<string>();
  private nextId = 1;

  private readonly autopilot = new Autopilot();

  private yaw = 0;
  private mouseYawRate = 0;
  private readonly vel = new THREE.Vector3();
  private integrity = 100;
  private score = 0;
  private friendliesLost = 0;
  private fireTimer = 0;
  private startTime = 0;

  // Pre-mission snapshot so we can restore the scroll experience on exit
  private readonly snap = {
    rigPos: new THREE.Vector3(),
    rigRot: new THREE.Euler(),
    camPos: new THREE.Vector3(),
    camTarget: new THREE.Vector3(),
  };

  // DOM
  private readonly ui = document.getElementById("sim-ui")!;
  private readonly brief = document.getElementById("sim-brief")!;
  private readonly endCard = document.getElementById("sim-end")!;
  private readonly endTitle = document.getElementById("sim-end-title")!;
  private readonly endStats = document.getElementById("sim-end-stats")!;
  private readonly targetsEl = document.getElementById("sim-targets")!;
  private readonly integrityEl = document.getElementById("sim-integrity")!;
  private readonly scoreEl = document.getElementById("sim-score")!;
  private readonly modeEl = document.getElementById("sim-mode")!;
  private readonly iffEl = document.getElementById("sim-iff")!;
  private readonly alertEl = document.getElementById("sim-alert")!;
  private readonly damageEl = document.getElementById("sim-damage")!;

  constructor(
    private readonly sm: SceneManager,
    private readonly droneRig: DroneRig
  ) {
    sm.onUpdate(this.update);

    this.autopilot.onStatus = (mode) => this.showMode(mode);

    window.addEventListener("keydown", (e) => {
      if (!this.active) return;
      if (["Space", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.code)) {
        e.preventDefault();
      }
      if (e.code === "Escape") this.exit();
      if (e.code === "KeyT" && !this.over) this.autopilot.toggle();
      this.keys.add(e.code);
      this.brief.classList.add("hidden");
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("mousemove", (e) => {
      if (!this.active) return;
      const off = e.clientX / window.innerWidth - 0.5;
      this.mouseYawRate = Math.abs(off) < 0.12 ? 0 : -off * 2.2;
    });
    window.addEventListener("mousedown", (e) => {
      if (!this.active || this.over) return;
      if ((e.target as HTMLElement).closest(".sim__end")) return;
      this.keys.add("Mouse0");
      this.brief.classList.add("hidden");
    });
    window.addEventListener("mouseup", () => this.keys.delete("Mouse0"));

    document.getElementById("sim-retry")!.addEventListener("click", () => this.reset());
    document.getElementById("sim-exit")!.addEventListener("click", () => this.exit());
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  start(): void {
    if (this.active) return;
    const { rig } = this.droneRig;

    this.snap.rigPos.copy(rig.position);
    this.snap.rigRot.copy(rig.rotation);
    this.snap.camPos.copy(this.sm.camera.position);
    this.snap.camTarget.copy(this.sm.camTarget);

    document.body.style.overflow = "hidden";
    (document.querySelector("main") as HTMLElement).style.display = "none";
    document.getElementById("reticle")!.classList.remove("is-active", "is-locked");
    this.ui.classList.remove("hidden");
    this.brief.classList.remove("hidden");
    this.endCard.classList.add("hidden");

    this.active = true;
    this.reset();
  }

  private reset(): void {
    const { rig, explodables } = this.droneRig;

    for (const part of explodables) {
      part.position.copy(part.userData.basePos as THREE.Vector3);
    }
    rig.position.set(0, 1.2, 0);
    rig.rotation.set(0, 0, 0);
    rig.scale.set(1, 1, 1);
    this.yaw = 0;
    this.vel.set(0, 0, 0);
    this.integrity = 100;
    this.score = 0;
    this.friendliesLost = 0;
    this.over = false;
    this.fireTimer = 0;
    this.startTime = performance.now();
    this.endCard.classList.add("hidden");
    if (this.autopilot.enabled) this.autopilot.toggle(); // back to manual
    this.showMode("manual");

    this.clearProjectiles();
    this.clearContacts();
    for (let i = 0; i < HOSTILE_COUNT; i++) this.spawnContact("hostile", i, HOSTILE_COUNT);
    for (let i = 0; i < FRIENDLY_COUNT; i++) this.spawnContact("friendly", i, FRIENDLY_COUNT);
    this.refreshHud();
  }

  private exit(): void {
    if (!this.active) return;
    this.active = false;
    if (this.autopilot.enabled) this.autopilot.toggle();

    this.clearProjectiles();
    this.clearContacts();

    const { rig } = this.droneRig;
    rig.position.copy(this.snap.rigPos);
    rig.rotation.copy(this.snap.rigRot);
    this.sm.camera.position.copy(this.snap.camPos);
    this.sm.camTarget.copy(this.snap.camTarget);

    this.ui.classList.add("hidden");
    (document.querySelector("main") as HTMLElement).style.display = "";
    document.body.style.overflow = "";
  }

  // ==========================================================================
  // Contacts
  // ==========================================================================

  private spawnContact(kind: Kind, i: number, total: number): void {
    const hostile = kind === "hostile";
    const group = new THREE.Group();

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 12, 12),
      new THREE.MeshStandardMaterial({
        color: hostile ? 0x1a1416 : 0x14181a,
        roughness: 0.5,
        metalness: 0.6,
      })
    );
    group.add(core);

    for (let a = 0; a < 4; a++) {
      const angle = Math.PI / 4 + (a * Math.PI) / 2;
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(0.3, 0.025, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x121214, roughness: 0.6, metalness: 0.5 })
      );
      arm.rotation.y = angle;
      arm.position.set(Math.cos(angle) * 0.16, 0, -Math.sin(angle) * 0.16);
      group.add(arm);
    }

    // Emitter: red eye for hostiles, green beacon for friendlies.
    // This is the visual truth — the sensor stream only carries a noisy hue.
    const emitter = new THREE.Mesh(
      new THREE.SphereGeometry(0.05, 10, 10),
      new THREE.MeshStandardMaterial({
        color: hostile ? 0x140202 : 0x021207,
        emissive: hostile ? 0xff2233 : 0x00ff6a,
        emissiveIntensity: 3.5,
      })
    );
    if (hostile) emitter.position.z = -0.12;
    else emitter.position.y = 0.12;
    group.add(emitter);

    const ringAngle = (i / total) * Math.PI * 2 + (hostile ? 0 : 0.8);
    const r = hostile ? 8.5 + Math.random() * 1.5 : 5 + Math.random() * 3;
    group.position.set(
      Math.cos(ringAngle) * r,
      1 + Math.random() * 2.5,
      Math.sin(ringAngle) * r
    );

    this.sm.scene.add(group);
    this.contacts.push({
      id: this.nextId++,
      kind,
      group,
      alive: true,
      fireCooldown: 1.5 + Math.random() * 2,
      bobPhase: Math.random() * Math.PI * 2,
      // Noisy sensor signatures (what the AI actually receives)
      hue: hostile
        ? Math.max(0, 0.02 + (Math.random() - 0.5) * 0.06)
        : 0.33 + (Math.random() - 0.5) * 0.06,
      rf: hostile
        ? 0.8 + (Math.random() - 0.5) * 0.2
        : 0.3 + (Math.random() - 0.5) * 0.2,
      vel: new THREE.Vector3(),
      prevPos: group.position.clone(),
      waypoint: this.randomWaypoint(),
    });
  }

  private randomWaypoint(): THREE.Vector3 {
    return new THREE.Vector3(
      (Math.random() - 0.5) * 16,
      1 + Math.random() * 3,
      (Math.random() - 0.5) * 16
    );
  }

  private clearContacts(): void {
    for (const c of this.contacts) this.sm.scene.remove(c.group);
    this.contacts.length = 0;
  }

  private clearProjectiles(): void {
    for (const b of this.bolts) this.sm.scene.remove(b.mesh);
    for (const d of this.debris) this.sm.scene.remove(d.mesh);
    this.bolts = [];
    this.debris = [];
  }

  // ==========================================================================
  // Combat helpers
  // ==========================================================================

  private fireBolt(from: THREE.Vector3, dir: THREE.Vector3, hostile: boolean): void {
    const mesh = new THREE.Mesh(boltGeo, hostile ? hostileBoltMat : playerBoltMat);
    mesh.position.copy(from);
    this.sm.scene.add(mesh);
    this.bolts.push({
      mesh,
      vel: dir.clone().multiplyScalar(hostile ? 7 : 15),
      life: 2.2,
      hostile,
    });
  }

  private explode(at: THREE.Vector3, friendly = false): void {
    const flash = new THREE.Mesh(
      flashGeo,
      new THREE.MeshBasicMaterial({
        color: friendly ? 0xffffff : 0x00ff6a,
        transparent: true,
        opacity: 0.9,
      })
    );
    flash.position.copy(at);
    flash.scale.setScalar(0.2);
    this.sm.scene.add(flash);
    this.debris.push({ mesh: flash, vel: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0.35 });

    for (let i = 0; i < 10; i++) {
      const d = new THREE.Mesh(debrisGeo, debrisMat);
      d.position.copy(at);
      this.sm.scene.add(d);
      this.debris.push({
        mesh: d,
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 4,
          Math.random() * 3,
          (Math.random() - 0.5) * 4
        ),
        spin: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8),
        life: 0.9,
      });
    }
  }

  private showAlert(text: string): void {
    this.alertEl.textContent = text;
    this.alertEl.classList.remove("show");
    void this.alertEl.offsetWidth;
    this.alertEl.classList.add("show");
  }

  private showMode(mode: AutopilotMode): void {
    this.modeEl.textContent =
      mode === "manual" ? "MANUAL" : mode === "linked" ? "AUTO·AI LINK" : "AUTO·ONBOARD";
    this.modeEl.classList.toggle("auto", mode !== "manual");
    if (mode === "linked") this.showAlert("AI BRAIN LINKED — PYTHON CONTROLLER ACTIVE");
  }

  private refreshHud(): void {
    const remaining = this.contacts.filter((c) => c.alive && c.kind === "hostile").length;
    this.targetsEl.textContent = `${remaining}`;
    this.integrityEl.textContent = `${Math.max(0, Math.round(this.integrity))}%`;
    this.integrityEl.classList.toggle("warn", this.integrity <= 35);
    this.scoreEl.textContent = `${this.score}`;
  }

  private end(victory: boolean): void {
    this.over = true;
    const elapsed = (performance.now() - this.startTime) / 1000;
    const ff = this.friendliesLost > 0 ? ` · FRIENDLIES LOST ${this.friendliesLost}` : "";
    if (victory) {
      const bonus = Math.max(0, Math.round((90 - elapsed) * 10));
      this.score += bonus;
      this.endTitle.textContent = "MISSION COMPLETE";
      this.endStats.textContent = `ALL HOSTILES NEUTRALIZED · TIME ${elapsed.toFixed(
        1
      )}S · TIME BONUS +${bonus}${ff} · FINAL SCORE ${this.score}`;
    } else {
      this.endTitle.textContent = "MISSION FAILED";
      this.endStats.textContent = `AIRFRAME INTEGRITY LOST · HOSTILES REMAINING ${
        this.contacts.filter((c) => c.alive && c.kind === "hostile").length
      }${ff} · SCORE ${this.score}`;
    }
    this.refreshHud();
    this.endCard.classList.remove("hidden");
  }

  // ==========================================================================
  // Sensor snapshot for the AI brains
  // ==========================================================================

  private buildSnapshot(): SimSnapshot {
    const { rig } = this.droneRig;
    return {
      player: {
        pos: rig.position.toArray() as [number, number, number],
        yaw: this.yaw,
        vel: this.vel.toArray() as [number, number, number],
      },
      contacts: this.contacts
        .filter((c) => c.alive)
        .map((c) => ({
          id: c.id,
          pos: c.group.position.toArray() as [number, number, number],
          vel: c.vel.toArray() as [number, number, number],
          hue: c.hue,
          rf: c.rf,
        })),
      hostileBolts: this.bolts
        .filter((b) => b.hostile)
        .map((b) => ({
          pos: b.mesh.position.toArray() as [number, number, number],
          vel: b.vel.toArray() as [number, number, number],
        })),
      arena: { xz: ARENA_XZ, yMax: ARENA_Y_MAX },
    };
  }

  // ==========================================================================
  // Per-frame update
  // ==========================================================================

  private update = (dt: number, elapsed: number): void => {
    if (!this.active) return;
    const { rig } = this.droneRig;
    const cam = this.sm.camera;

    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);

    // --- Controls: keyboard OR autopilot ----------------------------------
    if (!this.over) {
      let yawRate = 0;
      const accel = new THREE.Vector3();
      let wantFire = false;

      if (this.autopilot.enabled) {
        const cmd = this.autopilot.compute(this.buildSnapshot());
        yawRate = THREE.MathUtils.clamp(cmd.yawRate, -2.2, 2.2);
        accel
          .addScaledVector(fwd, THREE.MathUtils.clamp(cmd.move[0], -1, 1))
          .addScaledVector(right, THREE.MathUtils.clamp(cmd.move[1], -1, 1));
        accel.y += THREE.MathUtils.clamp(cmd.move[2], -1, 1);
        if (accel.lengthSq() > 1) accel.normalize();
        accel.multiplyScalar(9);
        wantFire = cmd.fire;

        // IFF readout for the current target
        if (cmd.targetId != null) {
          this.iffEl.textContent = `TGT-${cmd.targetId} ${
            (cmd.iff[cmd.targetId] ?? "?").toUpperCase()
          }`;
        } else {
          this.iffEl.textContent = "NO TARGET";
        }
      } else {
        yawRate = this.mouseYawRate;
        if (this.keys.has("ArrowLeft")) yawRate += 1.8;
        if (this.keys.has("ArrowRight")) yawRate -= 1.8;
        if (this.keys.has("KeyW")) accel.add(fwd);
        if (this.keys.has("KeyS")) accel.sub(fwd);
        if (this.keys.has("KeyD")) accel.add(right);
        if (this.keys.has("KeyA")) accel.sub(right);
        if (this.keys.has("KeyR")) accel.y += 1;
        if (this.keys.has("KeyF")) accel.y -= 1;
        if (accel.lengthSq() > 0) accel.normalize().multiplyScalar(9);
        wantFire = this.keys.has("Space") || this.keys.has("Mouse0");
        this.iffEl.textContent = "—";
      }

      this.yaw += yawRate * dt;
      this.vel.addScaledVector(accel, dt);
      this.vel.multiplyScalar(Math.exp(-2.2 * dt));
      rig.position.addScaledVector(this.vel, dt);

      rig.position.x = THREE.MathUtils.clamp(rig.position.x, -ARENA_XZ, ARENA_XZ);
      rig.position.z = THREE.MathUtils.clamp(rig.position.z, -ARENA_XZ, ARENA_XZ);
      rig.position.y = THREE.MathUtils.clamp(rig.position.y, 0.3, ARENA_Y_MAX);

      rig.rotation.y = this.yaw;
      const localVelX = this.vel.dot(right);
      const localVelZ = this.vel.dot(fwd);
      rig.rotation.z = THREE.MathUtils.lerp(rig.rotation.z, -localVelX * 0.09, dt * 8);
      rig.rotation.x = THREE.MathUtils.lerp(rig.rotation.x, -localVelZ * 0.07, dt * 8);

      this.fireTimer -= dt;
      if (wantFire && this.fireTimer <= 0) {
        const muzzle = rig.position.clone().addScaledVector(fwd, 0.45);
        muzzle.y += 0.05;
        this.fireBolt(muzzle, fwd, false);
        this.fireTimer = 0.18;
      }
    }

    // --- Chase camera --------------------------------------------------------
    const camGoal = rig.position
      .clone()
      .addScaledVector(fwd, -3.2)
      .add(new THREE.Vector3(0, 1.3, 0));
    const k = 1 - Math.exp(-4.5 * dt);
    cam.position.lerp(camGoal, k);
    this.sm.camTarget.lerp(
      rig.position.clone().addScaledVector(fwd, 2).add(new THREE.Vector3(0, 0.2, 0)),
      k
    );

    // --- Contacts ---------------------------------------------------------
    for (const c of this.contacts) {
      if (!c.alive) continue;
      c.prevPos.copy(c.group.position);

      if (c.kind === "hostile") {
        const toPlayer = rig.position.clone().sub(c.group.position);
        toPlayer.y = 0;
        const dist = toPlayer.length();
        toPlayer.normalize();

        if (!this.over) {
          if (dist > 5) {
            c.group.position.addScaledVector(toPlayer, 1.25 * dt);
          } else {
            const tangent = new THREE.Vector3(-toPlayer.z, 0, toPlayer.x);
            c.group.position.addScaledVector(tangent, 0.95 * dt);
            c.group.position.addScaledVector(toPlayer, (dist - 5) * 0.4 * dt);
          }
        }
        c.group.position.y += Math.sin(elapsed * 1.8 + c.bobPhase) * 0.25 * dt;
        c.group.lookAt(rig.position);

        if (!this.over) {
          c.fireCooldown -= dt;
          if (c.fireCooldown <= 0 && dist < 7.5) {
            const aim = rig.position.clone().sub(c.group.position).normalize();
            this.fireBolt(c.group.position.clone().addScaledVector(aim, 0.25), aim, true);
            c.fireCooldown = 1.8 + Math.random() * 1.6;
          }
        }
      } else {
        // Friendly: wander between waypoints, never engages
        const toWp = c.waypoint.clone().sub(c.group.position);
        if (toWp.length() < 0.5) c.waypoint = this.randomWaypoint();
        else c.group.position.addScaledVector(toWp.normalize(), 0.7 * dt);
        c.group.position.y += Math.sin(elapsed * 1.4 + c.bobPhase) * 0.2 * dt;
        c.group.lookAt(c.waypoint);
      }

      // Sensor velocity estimate (finite difference)
      if (dt > 0) {
        c.vel.copy(c.group.position).sub(c.prevPos).divideScalar(dt);
      }
    }

    // --- Bolts: integrate, collide, expire -------------------------------
    const keptBolts: Bolt[] = [];
    for (const b of this.bolts) {
      b.mesh.position.addScaledVector(b.vel, dt);
      b.life -= dt;
      let dead = b.life <= 0;

      if (!dead && !b.hostile) {
        for (const c of this.contacts) {
          if (!c.alive) continue;
          if (b.mesh.position.distanceTo(c.group.position) < 0.42) {
            c.alive = false;
            this.sm.scene.remove(c.group);
            dead = true;
            if (c.kind === "hostile") {
              this.explode(c.group.position);
              this.score += 100;
              if (
                this.contacts.every((x) => !x.alive || x.kind === "friendly") &&
                !this.over
              ) {
                this.refreshHud();
                this.end(true);
              }
            } else {
              this.explode(c.group.position, true);
              this.score -= 300;
              this.friendliesLost++;
              this.showAlert("BLUE ON BLUE — FRIENDLY DESTROYED · CEASE FIRE");
            }
            this.refreshHud();
            break;
          }
        }
      } else if (!dead && b.hostile && !this.over) {
        if (b.mesh.position.distanceTo(rig.position) < 0.45) {
          this.integrity -= 12;
          dead = true;
          this.damageEl.classList.remove("hit");
          void this.damageEl.offsetWidth;
          this.damageEl.classList.add("hit");
          this.refreshHud();
          if (this.integrity <= 0) this.end(false);
        }
      }

      if (dead) this.sm.scene.remove(b.mesh);
      else keptBolts.push(b);
    }
    this.bolts = keptBolts;

    // --- Debris / explosion flashes ----------------------------------------
    const keptDebris: Debris[] = [];
    for (const d of this.debris) {
      d.life -= dt;
      if (d.life <= 0) {
        this.sm.scene.remove(d.mesh);
        continue;
      }
      d.vel.y -= 4 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      d.mesh.rotation.x += d.spin.x * dt;
      d.mesh.rotation.y += d.spin.y * dt;
      const mat = d.mesh.material as THREE.Material & { opacity?: number };
      if (mat.transparent) {
        d.mesh.scale.addScalar(dt * 6);
        mat.opacity = Math.max(0, d.life / 0.35);
      }
      keptDebris.push(d);
    }
    this.debris = keptDebris;
  };
}
