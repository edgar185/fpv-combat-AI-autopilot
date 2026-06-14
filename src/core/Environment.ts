import * as THREE from "three";
import type { SceneManager } from "./SceneManager";

/**
 * Tactical lighting rig + environment dressing (grid floor, dust).
 * Swap in an HDRI via PMREMGenerator later for full PBR reflections —
 * see README "Adding the HDRI".
 */
export function createEnvironment(sm: SceneManager): void {
  const { scene } = sm;

  // --- Lights ------------------------------------------------------------
  const ambient = new THREE.AmbientLight(0x2a3a33, 0.6);
  scene.add(ambient);

  // Key: cool-white tactical spotlight from above-front
  const key = new THREE.SpotLight(0xdfffe9, 60, 30, Math.PI / 5, 0.4, 1.4);
  key.position.set(3, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0005;
  scene.add(key);

  // Rim: tactical green from behind-low for the silhouette glow
  const rim = new THREE.SpotLight(0x00ff6a, 35, 25, Math.PI / 4, 0.6, 1.2);
  rim.position.set(-4, 1.5, -5);
  scene.add(rim);

  // Fill: faint cold bounce
  const fill = new THREE.DirectionalLight(0x18242c, 1.2);
  fill.position.set(-3, 2, 3);
  scene.add(fill);

  // --- Tactical grid floor ------------------------------------------------
  const grid = new THREE.GridHelper(60, 60, 0x00ff6a, 0x0c1a14);
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.35;
  grid.position.y = -1.2;
  scene.add(grid);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshStandardMaterial({
      color: 0x05080a,
      roughness: 0.95,
      metalness: 0,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.21;
  floor.receiveShadow = true;
  scene.add(floor);

  // --- Battlefield dust particles -----------------------------------------
  const COUNT = 400;
  const positions = new Float32Array(COUNT * 3);
  for (let i = 0; i < COUNT; i++) {
    positions[i * 3 + 0] = (Math.random() - 0.5) * 18;
    positions[i * 3 + 1] = Math.random() * 6 - 1;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 18;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const dust = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({
      color: 0x4d6b5c,
      size: 0.02,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    })
  );
  scene.add(dust);

  // Slow drift
  sm.onUpdate((dt) => {
    dust.rotation.y += dt * 0.015;
  });
}
