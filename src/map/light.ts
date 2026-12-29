// The light of a street view: sun and sky, and the sun's shadows. The sun stands still, and the shadows are drawn once
// for a scene and not once a frame, so looking about costs no more than it did.
import type * as ThreeNs from 'three';
import type { Three } from './street3d';

/** Shadows reach this far from the viewer (m), about where the fog begins. */
const REACH = 105;
/** The side of the shadow map in pixels: one is about 10 cm. Twice this looks little sharper and costs twice the time. */
const DETAIL = 2048;
/** From the ground towards the sun: in the south-east, 47 degrees up. */
export const SUN = { x: 0.52, y: 0.73, z: 0.44 };
/** How far off the sun's camera stands, and how deep it sees (m): past the tallest tower, either side of the viewer. */
const AWAY = 260, DEPTH = 520;

export interface Light {
  /** Moves the sun's shadows to the scene about this point (three.js coordinates) and has them drawn again. */
  at(x: number, y: number, z: number): void;
  /** Has the shadows drawn again where they are. */
  again(): void;
  dispose(): void;
}

/** Lights the scene. */
export function makeLight(THREE: Three, renderer: ThreeNs.WebGLRenderer, scene: ThreeNs.Scene): Light {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  // bright sunlight rolls off softly instead of burning out
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  const sky = new THREE.HemisphereLight('#dbe8f6', '#a89f8a', 2.3);
  const sun = new THREE.DirectionalLight('#ffe9c4', 3.6);
  sun.castShadow = true;
  const c = sun.shadow.camera;
  c.left = c.bottom = -REACH;
  c.right = c.top = REACH;
  c.near = 1;
  c.far = DEPTH;
  c.updateProjectionMatrix();
  sun.shadow.mapSize.set(DETAIL, DETAIL);
  sun.shadow.bias = -0.0006;
  scene.add(sky, sun, sun.target);
  return {
    at(x, y, z) {
      sun.target.position.set(x, y, z);
      sun.position.set(x + SUN.x * AWAY, y + SUN.y * AWAY, z + SUN.z * AWAY);
      renderer.shadowMap.needsUpdate = true;
    },
    again() { renderer.shadowMap.needsUpdate = true; },
    dispose: () => { sun.dispose(); sky.dispose(); },
  };
}
