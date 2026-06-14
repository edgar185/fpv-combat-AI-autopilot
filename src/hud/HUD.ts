import type { SceneManager } from "../core/SceneManager";
import type { DroneRig } from "../drone/PlaceholderDrone";

/**
 * Live telemetry for the tactical HUD overlay.
 * Pure DOM updates, throttled to ~10Hz so it never competes with rendering.
 */
export class HUD {
  private readonly altEl = document.getElementById("hud-alt")!;
  private readonly spdEl = document.getElementById("hud-spd")!;
  private readonly timerEl = document.getElementById("hud-timer")!;
  private readonly windEl = document.getElementById("hud-wind")!;
  private readonly fpsEl = document.getElementById("hud-fps")!;
  private readonly root = document.getElementById("hud")!;

  private lastScrollY = window.scrollY;
  private speed = 0;
  private accumulator = 0;
  private readonly t0 = performance.now();

  constructor(
    private readonly sm: SceneManager,
    private readonly droneRig: DroneRig
  ) {
    sm.onUpdate(this.update);
  }

  reveal(): void {
    this.root.style.transition = "opacity 0.8s ease";
    this.root.style.opacity = "1";
  }

  private update = (dt: number): void => {
    // Fake airspeed from scroll velocity (smoothed)
    const dy = Math.abs(window.scrollY - this.lastScrollY);
    this.lastScrollY = window.scrollY;
    const instSpeed = dt > 0 ? (dy / dt) * 0.02 : 0;
    this.speed += (instSpeed - this.speed) * Math.min(1, dt * 6);

    this.accumulator += dt;
    if (this.accumulator < 0.1) return; // ~10Hz DOM writes
    this.accumulator = 0;

    const worldY = this.droneRig.rig.position.y + this.droneRig.drone.position.y;
    this.altEl.textContent = `${Math.max(0, (worldY + 1.2) * 10).toFixed(1)}M`;
    this.spdEl.textContent = `${this.speed.toFixed(1)}M/S`;
    this.windEl.textContent = `${(2.1 + Math.sin(performance.now() * 0.0004) * 0.8).toFixed(1)}M/S`;
    this.fpsEl.textContent = `${this.sm.fps}`;

    const elapsed = (performance.now() - this.t0) / 1000;
    const h = String(Math.floor(elapsed / 3600)).padStart(2, "0");
    const m = String(Math.floor((elapsed % 3600) / 60)).padStart(2, "0");
    const s = String(Math.floor(elapsed % 60)).padStart(2, "0");
    this.timerEl.textContent = `${h}:${m}:${s}`;
  };
}
