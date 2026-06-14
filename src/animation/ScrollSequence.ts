import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import * as THREE from "three";
import type { SceneManager } from "../core/SceneManager";
import type { DroneRig } from "../drone/PlaceholderDrone";

gsap.registerPlugin(ScrollTrigger);

/**
 * The 7-section cinematic timeline.
 *
 * Pattern: the canvas is fixed full-screen behind the page. Each <section>
 * gets pinned while its own scrubbed timeline drives the camera, the drone
 * rig, and the HUD. Every tween targets transforms only — geometry is never
 * swapped — which is what keeps this at 60fps.
 */
export function initScrollSequence(
  sm: SceneManager,
  droneRig: DroneRig,
  reducedMotion: boolean
): void {
  const { camera, camTarget } = sm;
  const { rig, explodables } = droneRig;
  const reticle = document.getElementById("reticle")!;
  const reticleLabel = document.getElementById("reticle-label")!;

  // Smoothed scrub feels cinematic; reduced-motion users get direct mapping
  const scrub: number | boolean = reducedMotion ? true : 1;

  const pinned = (trigger: string, end = "+=140%") => ({
    trigger,
    start: "top top",
    end,
    pin: true,
    scrub,
    anticipatePin: 1,
  });

  // Helper: tween camera FOV (needs projection-matrix refresh)
  const fovTo = (tl: gsap.core.Timeline, fov: number, pos: number, dur = 1) => {
    tl.to(
      camera,
      {
        fov,
        duration: dur,
        ease: "none",
        onUpdate: () => camera.updateProjectionMatrix(),
      },
      pos
    );
  };

  // ==========================================================================
  // SECTION 1 — Drone enters from darkness, camera pushes forward
  // ==========================================================================
  {
    // Starting state: drone low and far, scene dark
    rig.position.set(0, -0.4, -6);
    rig.rotation.y = 0.4;

    const tl = gsap.timeline({ scrollTrigger: pinned("#s1", "+=120%") });
    tl.to(rig.position, { y: 0.6, z: 0, ease: "power1.inOut" }, 0)
      .to(rig.rotation, { y: 0, ease: "none" }, 0)
      .to(camera.position, { x: 0, y: 1.4, z: 3.6, ease: "power1.inOut" }, 0)
      .to(camTarget, { y: 0.6, ease: "none" }, 0)
      .to(".panel__content--center .display", { opacity: 0.15, ease: "none" }, 0.5);
  }

  // ==========================================================================
  // SECTION 2 — 180° rotation, carbon details, HUD callouts
  // ==========================================================================
  {
    const tl = gsap.timeline({ scrollTrigger: pinned("#s2", "+=180%") });
    tl.to(rig.rotation, { y: Math.PI, ease: "none", duration: 2 }, 0)
      .to(camera.position, { x: 1.8, y: 0.9, z: 2.6, ease: "power1.inOut", duration: 2 }, 0)
      .fromTo(
        ".callout--s2",
        { opacity: 0, x: -24 },
        { opacity: 1, x: 0, stagger: 0.25, duration: 0.5, ease: "power2.out" },
        0.4
      );
  }

  // ==========================================================================
  // SECTION 3 — Acceleration, FOV punch, targeting activates
  // ==========================================================================
  {
    const tl = gsap.timeline({
      scrollTrigger: {
        ...pinned("#s3", "+=140%"),
        onEnter: () => reticle.classList.add("is-active"),
        onLeaveBack: () => reticle.classList.remove("is-active"),
      },
    });
    tl.to(rig.rotation, { y: Math.PI * 2, x: -0.12, ease: "power1.in", duration: 1.5 }, 0)
      .to(rig.position, { z: -2.5, ease: "power2.in", duration: 1.5 }, 0)
      .to(camera.position, { x: 0, y: 1.1, z: 4.2, ease: "none", duration: 1.5 }, 0);
    fovTo(tl, 75, 0, 1.5); // FOV widen = perceived speed (motion-blur stand-in)
    tl.to(rig.position, { z: 0, ease: "power2.out", duration: 1 }, 1.5)
      .to(rig.rotation, { x: 0, ease: "power1.out", duration: 1 }, 1.5);
    fovTo(tl, 60, 1.5, 1);
  }

  // ==========================================================================
  // SECTION 4 — Exploded durability view
  // ==========================================================================
  {
    const tl = gsap.timeline({ scrollTrigger: pinned("#s4", "+=220%") });

    // Slow drift to a 3/4 inspection angle
    tl.to(camera.position, { x: 2.4, y: 1.6, z: 3.0, ease: "power1.inOut", duration: 2 }, 0)
      .to(rig.rotation, { y: Math.PI * 2.25, ease: "none", duration: 3 }, 0);

    // Every explodable part travels base → base + offset
    explodables.forEach((part, i) => {
      const base = part.userData.basePos as THREE.Vector3;
      const off = part.userData.explode as THREE.Vector3;
      tl.to(
        part.position,
        {
          x: base.x + off.x,
          y: base.y + off.y,
          z: base.z + off.z,
          ease: "power2.inOut",
          duration: 1.6,
        },
        0.2 + (i % 5) * 0.08 // slight cascade
      );
    });

    tl.fromTo(
      ".callout--s4",
      { opacity: 0, x: 24 },
      { opacity: 1, x: 0, stagger: 0.2, duration: 0.4, ease: "power2.out" },
      1.0
    );
  }

  // ==========================================================================
  // SECTION 5 — Reassembly + attack stance
  // ==========================================================================
  {
    const tl = gsap.timeline({ scrollTrigger: pinned("#s5", "+=140%") });

    explodables.forEach((part, i) => {
      const base = part.userData.basePos as THREE.Vector3;
      tl.to(
        part.position,
        { x: base.x, y: base.y, z: base.z, ease: "power3.inOut", duration: 1.2 },
        (i % 5) * 0.05
      );
    });

    // Snap into aggressive nose-down stance
    tl.to(rig.rotation, { x: -0.22, y: Math.PI * 2, ease: "power2.out", duration: 0.8 }, 1.1)
      .to(camera.position, { x: -1.6, y: 0.7, z: 3.2, ease: "power1.inOut", duration: 1 }, 0.8)
      .to(rig.scale, { x: 1.06, y: 1.06, z: 1.06, ease: "power2.out", duration: 0.4 }, 1.2)
      .to(rig.scale, { x: 1, y: 1, z: 1, duration: 0.4 }, 1.6);
  }

  // ==========================================================================
  // SECTION 6 — Battlefield banking + target lock
  // ==========================================================================
  {
    const tl = gsap.timeline({
      scrollTrigger: {
        ...pinned("#s6", "+=200%"),
        onEnter: () => {
          reticle.classList.add("is-active", "is-locked");
          reticleLabel.textContent = "TARGET LOCK";
        },
        onLeaveBack: () => {
          reticle.classList.remove("is-locked");
          reticleLabel.textContent = "TRACKING";
        },
        onLeave: () => reticle.classList.remove("is-active", "is-locked"),
        onEnterBack: () => reticle.classList.add("is-active", "is-locked"),
      },
    });

    tl.to(rig.rotation, {
      keyframes: [
        { z: 0.45, y: Math.PI * 2.15, duration: 1 },
        { z: -0.45, y: Math.PI * 1.85, duration: 1.4 },
        { z: 0, y: Math.PI * 2, x: 0, duration: 1 },
      ],
      ease: "none",
    }, 0)
      .to(rig.position, {
        keyframes: [
          { x: 1.4, duration: 1 },
          { x: -1.4, duration: 1.4 },
          { x: 0, duration: 1 },
        ],
        ease: "none",
      }, 0)
      .to(camera.position, { x: 0, y: 1.8, z: 4.6, ease: "power1.inOut", duration: 2 }, 0);
  }

  // ==========================================================================
  // SECTION 7 — Hero orbit + CTA
  // ==========================================================================
  {
    const orbit = { angle: 0 };
    const RADIUS = 3.4;
    const tl = gsap.timeline({ scrollTrigger: pinned("#s7", "+=180%") });

    tl.to(orbit, {
      angle: Math.PI * 1.5,
      ease: "none",
      duration: 3,
      onUpdate: () => {
        camera.position.x = Math.sin(orbit.angle) * RADIUS;
        camera.position.z = Math.cos(orbit.angle) * RADIUS;
        camera.position.y = 1.2 + Math.sin(orbit.angle * 0.5) * 0.5;
      },
    }, 0)
      .fromTo(
        "#s7 .panel__content",
        { opacity: 0, y: 40 },
        { opacity: 1, y: 0, duration: 1, ease: "power2.out" },
        1.8
      );
  }

  ScrollTrigger.refresh();
}
