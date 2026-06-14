# FPV COMBAT — Cinematic Scroll Landing Page

Scroll-driven 3D landing page scaffold. Vite + TypeScript + Three.js + GSAP ScrollTrigger.
Ships with a **procedural placeholder drone** so every scroll section is testable
immediately — swap in the production GLB when the asset is ready.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production bundle in dist/
npm run preview    # serve the production build locally
```

## Architecture

```
index.html                      Sections 1–7, HUD overlay, loading screen
src/
├── main.ts                     Boot sequence — wires everything together
├── style.css                   Design tokens, HUD, section layout
├── core/
│   ├── SceneManager.ts         Renderer, camera, resize, render loop, FPS
│   └── Environment.ts          Lights, tactical grid floor, dust particles
├── drone/
│   ├── PlaceholderDrone.ts     Procedural drone, named explodable parts
│   └── DroneLoader.ts          GLTF/DRACO swap-in path (same rig contract)
├── animation/
│   └── ScrollSequence.ts       All 7 GSAP ScrollTrigger section timelines
└── hud/
    └── HUD.ts                  Live telemetry (alt / speed / timer / FPS)
```

## The scroll choreography

| Section | Pin length | What happens |
|---|---|---|
| 1 Hero | 120% | Drone rises from darkness, camera push-in |
| 2 Reveal | 180% | 180° rotation, 4 HUD callouts stagger in |
| 3 Technology | 140% | Acceleration burst, FOV punch, reticle activates |
| 4 Durability | 220% | Full exploded view, cascading part separation |
| 5 Weapons Hot | 140% | Reassembly, nose-down attack stance, scale punch |
| 6 Battlefield | 200% | Left/right banking runs, TARGET LOCK reticle |
| 7 CTA | 180% | 270° camera orbit, CTA fades in |

All tweens hit **transforms only** (position / rotation / scale / FOV) — no
geometry swaps, no material churn. That's the 60fps guarantee.

## Swapping in the real drone (Meshy / Tripo3D / Blender)

1. Export GLB with **separately named meshes**. The contract:
   `frame, armorTop, armorBottom, battery, cameraUnit, flightController,
   escStack, motor0–motor3, propeller0–propeller3, antenna0–antenna1`
2. Drop it at `public/models/drone.glb`
3. In `src/main.ts`, replace `buildPlaceholderDrone()` with the
   `loadDroneGLB(...)` call (already written, commented above it).
4. Tune the explode offsets in `DroneLoader.ts → DEFAULT_EXPLODE_MAP`
   to match the real asset's scale.

If the AI generator returns a fused single mesh: separate it in Blender
(`Edit Mode → select linked → P → Selection`), rename the objects to the
contract names, set each part's origin to its own center
(`Object → Set Origin → Origin to Geometry`), then export GLB.
Clean pivots are what make the exploded view look engineered instead of broken.

## Adding the HDRI

For full PBR reflections on the carbon fiber:

```ts
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { PMREMGenerator } from "three";

const pmrem = new PMREMGenerator(sm.renderer);
new RGBELoader().load("/hdr/studio.hdr", (tex) => {
  sm.scene.environment = pmrem.fromEquirectangular(tex).texture;
  tex.dispose();
});
```

Good free sources: Poly Haven (`studio_small_09`, `industrial_pipe_and_valve` work
well for the dark-tactical look). Keep it as `scene.environment` only — leave
`scene.background` as the dark fog.

## Post-processing (next step)

Bloom on the green LEDs is the single highest-impact addition:
`npm i postprocessing`, then wrap the render call in an `EffectComposer`
with `BloomEffect` (threshold ~0.6, intensity ~1.2). Hook it in
`SceneManager.tick()` — replace `renderer.render(...)` with `composer.render(dt)`.

## Notes

- `prefers-reduced-motion` is respected: scrub smoothing off, idle bob off,
  prop spin slowed.
- Pixel ratio is clamped to 2 and DOM telemetry writes are throttled to 10Hz.
- The boot/loading screen is cosmetic right now; wire it to a
  `THREE.LoadingManager` once real assets exist (progress callback is
  already plumbed through `loadDroneGLB`).

## AI Autopilot (Python brain)

Mission mode includes an AI autopilot with friend-or-foe classification.
Press **T** during a mission to engage it.

Two brains, one interface:
- **AUTO·AI LINK** — the Python brain in `ai/autopilot_brain.py`, connected
  over WebSocket (`ws://localhost:8765`). A numpy logistic-regression IFF
  classifier (trained on synthetic sensor data at startup) labels each
  contact from noisy features only — emitter hue, RF signature, speed,
  approach rate. Ground truth is never transmitted. The flight controller
  runs lead pursuit, standoff orbiting, bolt evasion, bounds avoidance,
  and masks weapons release when a friendly enters the firing cone.
- **AUTO·ONBOARD** — TypeScript fallback in `src/simulator/Autopilot.ts`,
  used automatically when the Python server isn't running.

Run the Python brain:

```bash
cd ai
python3 -m venv venv
source venv/bin/activate     # Windows: venv\Scripts\activate
pip install -r requirements.txt
python autopilot_brain.py
```

Then start a mission and press T — the HUD mode switches to AUTO·AI LINK
and the Python process logs the link. Watch the IFF readout track the
current target's classification, and watch it hold fire when a friendly
(green beacon) crosses the gun line.
