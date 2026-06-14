import * as THREE from "three";

/**
 * AUTOPILOT — AI flight controller with friend-or-foe classification.
 *
 * Two brains, one interface:
 *   LINKED  — Python brain over WebSocket (ws://localhost:8765).
 *             Receives sensor-level state, returns steering + fire + IFF.
 *   ONBOARD — TypeScript fallback used when no Python link is available.
 *
 * The game never transmits ground-truth labels. Contacts are described only
 * by noisy sensor features (emitter hue, RF signature, speed) — the brain
 * must classify hostiles vs friendlies itself.
 */

export interface ContactSensor {
  id: number;
  pos: [number, number, number];
  vel: [number, number, number];
  hue: number; // noisy emitter hue: hostiles ~0.0 (red), friendlies ~0.33 (green)
  rf: number;  // noisy RF signature strength
}

export interface SimSnapshot {
  player: { pos: [number, number, number]; yaw: number; vel: [number, number, number] };
  contacts: ContactSensor[];
  hostileBolts: { pos: [number, number, number]; vel: [number, number, number] }[];
  arena: { xz: number; yMax: number };
}

export interface ControlCommand {
  yawRate: number;                    // rad/s, clamped ±2.2
  move: [number, number, number];     // [forward, strafe-right, vertical], each -1..1
  fire: boolean;
  targetId: number | null;
  iff: Record<string, "hostile" | "friendly">;
}

export type AutopilotMode = "manual" | "onboard" | "linked";

const WS_URL = "ws://localhost:8765";
const CMD_STALE_MS = 400;
const SEND_INTERVAL_MS = 50; // 20 Hz state stream

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class Autopilot {
  enabled = false;
  onStatus?: (mode: AutopilotMode) => void;

  private ws: WebSocket | null = null;
  private linked = false;
  private lastCmd: ControlCommand | null = null;
  private lastCmdAt = 0;
  private lastSendAt = 0;
  private orbitSign = 1;

  toggle(): void {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.connect();
      this.emitStatus();
    } else {
      this.ws?.close();
      this.ws = null;
      this.linked = false;
      this.emitStatus();
    }
  }

  private emitStatus(): void {
    this.onStatus?.(!this.enabled ? "manual" : this.linked ? "linked" : "onboard");
  }

  private connect(): void {
    if (this.ws) return;
    try {
      const ws = new WebSocket(WS_URL);
      this.ws = ws;
      ws.onopen = () => {
        this.linked = true;
        this.emitStatus();
      };
      ws.onmessage = (ev) => {
        try {
          const cmd = JSON.parse(ev.data as string) as ControlCommand;
          this.lastCmd = cmd;
          this.lastCmdAt = performance.now();
        } catch {
          /* malformed frame — ignore */
        }
      };
      const drop = () => {
        this.linked = false;
        this.ws = null;
        this.emitStatus();
      };
      ws.onclose = drop;
      ws.onerror = drop;
    } catch {
      this.linked = false;
    }
  }

  /** Called every frame by the Simulator while autopilot is enabled. */
  compute(state: SimSnapshot): ControlCommand {
    // Stream state to the Python brain (throttled)
    const now = performance.now();
    if (this.ws?.readyState === WebSocket.OPEN && now - this.lastSendAt > SEND_INTERVAL_MS) {
      this.ws.send(JSON.stringify({ type: "state", ...state }));
      this.lastSendAt = now;
    }

    // Use the linked brain if its commands are fresh; otherwise fall back
    if (this.linked && this.lastCmd && now - this.lastCmdAt < CMD_STALE_MS) {
      return this.lastCmd;
    }
    return this.onboardBrain(state);
  }

  // ==========================================================================
  // ONBOARD fallback brain (mirrors the Python logic, heuristic IFF)
  // ==========================================================================

  private onboardBrain(state: SimSnapshot): ControlCommand {
    const p = new THREE.Vector3(...state.player.pos);
    const yaw = state.player.yaw;
    const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);

    // --- IFF: classify every contact from sensor features -------------------
    const iff: Record<string, "hostile" | "friendly"> = {};
    for (const c of state.contacts) {
      iff[c.id] = c.hue < 0.17 && c.rf > 0.55 ? "hostile" : "friendly";
    }

    // --- Target selection: nearest classified hostile ------------------------
    let target: ContactSensor | null = null;
    let bestDist = Infinity;
    for (const c of state.contacts) {
      if (iff[c.id] !== "hostile") continue;
      const d = p.distanceTo(new THREE.Vector3(...c.pos));
      if (d < bestDist) {
        bestDist = d;
        target = c;
      }
    }

    const cmd: ControlCommand = {
      yawRate: 0,
      move: [0, 0, 0],
      fire: false,
      targetId: target ? target.id : null,
      iff,
    };
    if (!target) return cmd;

    // --- Lead pursuit ----------------------------------------------------
    const tPos = new THREE.Vector3(...target.pos);
    const tVel = new THREE.Vector3(...target.vel);
    const lead = tPos.clone().addScaledVector(tVel, bestDist / 15); // bolt speed 15
    const toLead = lead.clone().sub(p);
    const desiredYaw = Math.atan2(-toLead.x, -toLead.z);
    const err = wrapPi(desiredYaw - yaw);
    cmd.yawRate = THREE.MathUtils.clamp(err * 2.6, -2.2, 2.2);

    // Forward: close to 5u standoff; orbit when close
    let fwdCmd =
      Math.abs(err) < 0.7 ? THREE.MathUtils.clamp((bestDist - 5) * 0.5, -1, 1) : 0.15;
    let strafe = bestDist < 6.5 ? 0.8 * this.orbitSign : 0;
    const vert = THREE.MathUtils.clamp((tPos.y - p.y) * 1.4, -1, 1);

    // --- Bolt evasion: dodge the nearest closing hostile bolt -----------------
    for (const b of state.hostileBolts) {
      const bp = new THREE.Vector3(...b.pos);
      const bv = new THREE.Vector3(...b.vel);
      const rel = p.clone().sub(bp);
      const d = rel.length();
      if (d < 3 && rel.normalize().dot(bv.clone().normalize()) > 0.85) {
        this.orbitSign = bv.clone().cross(new THREE.Vector3(0, 1, 0)).dot(right) > 0 ? 1 : -1;
        strafe = this.orbitSign;
        break;
      }
    }

    // --- Arena bounds: steer back inside ----------------------------------
    const m = state.arena.xz - 1.5;
    if (Math.abs(p.x) > m || Math.abs(p.z) > m) {
      const inward = p.clone().multiplyScalar(-1).setY(0).normalize();
      fwdCmd = THREE.MathUtils.clamp(inward.dot(fwd) * 1.5, -1, 1);
      strafe = THREE.MathUtils.clamp(inward.dot(right) * 1.5, -1, 1);
    }
    cmd.move = [fwdCmd, strafe, vert];

    // --- Weapons release: aligned, in range, and NO friendly in the line ------
    if (Math.abs(err) < 0.12 && bestDist < 9) {
      let masked = false;
      for (const c of state.contacts) {
        if (iff[c.id] !== "friendly") continue;
        const cp = new THREE.Vector3(...c.pos);
        const toC = cp.clone().sub(p);
        const dC = toC.length();
        if (dC < bestDist + 0.5 && toC.normalize().angleTo(fwd) < 0.18) {
          masked = true; // friendly inside the firing cone — hold fire
          break;
        }
      }
      cmd.fire = !masked;
    }
    return cmd;
  }
}
