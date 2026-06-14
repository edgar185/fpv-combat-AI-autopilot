import "./style.css";
import { SceneManager } from "./core/SceneManager";
import { createEnvironment } from "./core/Environment";
import { buildPlaceholderDrone } from "./drone/PlaceholderDrone";
// When the production GLB is ready, swap to:
// import { loadDroneGLB } from "./drone/DroneLoader";
import { initScrollSequence } from "./animation/ScrollSequence";
import { HUD } from "./hud/HUD";
import { Simulator } from "./simulator/Simulator";

const REDUCED_MOTION = window.matchMedia(
  "(prefers-reduced-motion: reduce)"
).matches;

const BOOT_LINES = [
  "INITIALIZING TACTICAL SYSTEMS",
  "LOADING AIRFRAME GEOMETRY",
  "CALIBRATING FLIGHT CONTROLLER",
  "ESTABLISHING UPLINK",
  "SYSTEMS NOMINAL",
];

async function boot(): Promise<void> {
  const canvas = document.getElementById("stage") as HTMLCanvasElement;
  const loader = document.getElementById("loader")!;
  const loaderLog = document.getElementById("loader-log")!;
  const loaderFill = document.getElementById("loader-fill")!;

  // --- Scene -----------------------------------------------------------
  const sm = new SceneManager(canvas);
  createEnvironment(sm);

  // --- Drone: placeholder now, GLB later --------------------------------
  // Swap: const droneRig = await loadDroneGLB("/models/drone.glb", undefined,
  //         (f) => (loaderFill.style.width = `${f * 100}%`));
  const droneRig = buildPlaceholderDrone();
  sm.scene.add(droneRig.rig);
  sm.onUpdate((dt, t) => droneRig.update(dt, t, REDUCED_MOTION));

  // --- HUD ----------------------------------------------------------------
  const hud = new HUD(sm, droneRig);

  // --- Mission mode ---------------------------------------------------------
  const simulator = new Simulator(sm, droneRig);
  document.getElementById("launch-mission")!.addEventListener("click", (e) => {
    e.preventDefault();
    simulator.start();
  });

  // --- Boot sequence (cosmetic now; replace with real LoadingManager
  //     progress once the GLB / HDRI assets exist) -------------------------
  for (let i = 0; i < BOOT_LINES.length; i++) {
    loaderLog.textContent = BOOT_LINES[i];
    loaderFill.style.width = `${((i + 1) / BOOT_LINES.length) * 100}%`;
    await new Promise((r) => setTimeout(r, REDUCED_MOTION ? 60 : 260));
  }

  // --- Launch ---------------------------------------------------------
  sm.start();
  initScrollSequence(sm, droneRig, REDUCED_MOTION);
  loader.classList.add("is-done");
  hud.reveal();
}

boot().catch((err) => {
  console.error("[FPV COMBAT] boot failure:", err);
  const log = document.getElementById("loader-log");
  if (log) log.textContent = "SYSTEM FAULT — CHECK CONSOLE";
});
