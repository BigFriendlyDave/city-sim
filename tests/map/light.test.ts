import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SUN, makeLight } from '../../src/map/light';

describe('the light of a street view', () => {
  const setup = () => {
    const shadowMap = { enabled: false, type: 0, autoUpdate: true, needsUpdate: false };
    const scene = new THREE.Scene();
    const light = makeLight(THREE, { shadowMap } as unknown as THREE.WebGLRenderer, scene);
    return { shadowMap, scene, light, sun: scene.children.find((o) => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight };
  };

  it('draws the shadows when the scene changes, never of itself on every frame', () => {
    const { shadowMap, light } = setup();
    expect(shadowMap.enabled).toBe(true);
    expect(shadowMap.autoUpdate).toBe(false);
    expect(shadowMap.needsUpdate).toBe(false);
    light.at(0, 0, 0);
    expect(shadowMap.needsUpdate).toBe(true);
  });

  it('shines the same way everywhere, over a hundred metres about the viewer and the tallest towers', () => {
    const { scene, light, sun } = setup();
    for (const [x, y, z] of [[0, 0, 0], [8200, 60, 10450]]) {
      light.at(x, y, z);
      scene.updateMatrixWorld(true);
      const d = sun.position.clone().sub(sun.target.position).normalize();
      expect(d.distanceTo(new THREE.Vector3(SUN.x, SUN.y, SUN.z).normalize())).toBeLessThan(1e-3);
      sun.shadow.updateMatrices(sun);
      for (const p of [[0, 0, 0], [100, 0, 0], [-100, 0, 0], [0, 0, 100], [0, 0, -100], [30, 80, 30], [-60, 0, -60], [60, -20, -60]]) {
        const q = new THREE.Vector3(x + p[0], y + p[1], z + p[2]).project(sun.shadow.camera);
        expect(Math.max(Math.abs(q.x), Math.abs(q.y), Math.abs(q.z)), p.join()).toBeLessThan(1);
      }
    }
  });
});
