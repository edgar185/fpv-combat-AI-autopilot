import * as THREE from "three";
import {
  EffectComposer,
  RenderPass,
  EffectPass,
  BloomEffect,
} from "postprocessing";

export type UpdateFn = (dt: number, elapsed: number) => void;

/**
 * Owns the WebGL renderer, scene, camera, resize handling and the
 * render loop. v2: renders through an EffectComposer with selective
 * bloom on emissive materials (the tactical green LEDs).
 */
export class SceneManager {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** Point the camera looks at every frame. GSAP tweens this directly. */
  readonly camTarget = new THREE.Vector3(0, 0.6, 0);

  fps = 60;

  private readonly composer: EffectComposer;
  private readonly clock = new THREE.Clock();
  private readonly updaters: UpdateFn[] = [];
  private frames = 0;
  private fpsTimer = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x05080a);
    this.scene.fog = new THREE.FogExp2(0x05080a, 0.055);

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      100
    );
    this.camera.position.set(0, 2, 5);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false, // composer's MSAA handles AA
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // --- Post-processing: bloom on the LEDs --------------------------------
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 4,
    });
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(
      new EffectPass(
        this.camera,
        new BloomEffect({
          luminanceThreshold: 0.55,
          luminanceSmoothing: 0.25,
          intensity: 1.25,
          mipmapBlur: true,
        })
      )
    );

    window.addEventListener("resize", this.handleResize);
  }

  /** Register a per-frame callback. */
  onUpdate(fn: UpdateFn): void {
    this.updaters.push(fn);
  }

  start(): void {
    this.renderer.setAnimationLoop(this.tick);
  }

  private tick = (): void => {
    const dt = this.clock.getDelta();
    const elapsed = this.clock.elapsedTime;

    for (const fn of this.updaters) fn(dt, elapsed);

    this.camera.lookAt(this.camTarget);
    this.composer.render(dt);

    // lightweight FPS monitor
    this.frames++;
    this.fpsTimer += dt;
    if (this.fpsTimer >= 0.5) {
      this.fps = Math.round(this.frames / this.fpsTimer);
      this.frames = 0;
      this.fpsTimer = 0;
    }
  };

  private handleResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.composer.setSize(window.innerWidth, window.innerHeight);
  };
}
