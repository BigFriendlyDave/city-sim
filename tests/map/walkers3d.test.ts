import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { figureOf, makeWalkers } from '../../src/map/walkers3d';
import type { City } from '../../src/model/types';
import { buildScene, worldOf } from '../../src/street/scene';
import { along, walkersNear } from '../../src/street/walkers';

let city: City;
beforeAll(() => { city = generateCity(433, { size: 15000 }); }, 120_000);
const made = (at: { x: number; y: number }) => { const v = makeWalkers(THREE, city); v.street(buildScene(city, { pos: at } as never)); return v; };

describe('people drawn', () => {
  it('stand on the pavement with a foot down, clear of each other', () => {
    const at = city.centre, v = made(at), feet: number[] = [];
    v.place(5000, { ...at, z: 0 }, false);
    const shown = v.shown();
    expect(shown.length).toBeGreaterThan(3);
    for (const a of shown) for (const b of shown) if (a.id < b.id) expect(dist(a.at, b.at)).toBeGreaterThan(0.25);
    const box = new THREE.Box3(), m = new THREE.Matrix4();
    const meshes = v.all.children as THREE.InstancedMesh[];
    shown.forEach((p, i) => {
      let low = Infinity, high = -Infinity;
      for (const mesh of meshes) {
        if ((mesh.material as THREE.MeshBasicMaterial).transparent) continue;
        mesh.geometry.computeBoundingBox();
        for (let k = 0; k < mesh.count; k++) {
          mesh.getMatrixAt(k, m);
          box.copy(mesh.geometry.boundingBox!).applyMatrix4(m);
          const c = box.getCenter(new THREE.Vector3());
          if (Math.hypot(c.x - p.at.x, c.z - p.at.y) > 0.9 || shown.some((q, j) => j !== i && dist(q.at, p.at) < 2)) continue;
          low = Math.min(low, box.min.y - p.z);
          high = Math.max(high, box.max.y - p.z);
        }
      }
      if (low === Infinity) return;
      feet.push(low);
      expect(high).toBeGreaterThan(1.4);
      expect(high).toBeLessThan(2.05);
    });
    expect(feet.length).toBeGreaterThan(2);
    for (const f of feet) expect(Math.abs(f)).toBeLessThan(0.12);
    v.dispose();
  });

  it('come down the steps of their door', () => {
    const w = worldOf(city), stairs = city.plots.filter((p) => p.type === 'terrace' || p.type === 'tenement');
    for (let k = 0; k < stairs.length; k += 97) {
      const at = stairs[k].footprint[0], up = walkersNear(w, at, 40, 5000).find((x) => x.way.from.climb > 0.3 && dist(x.way.from.at, at) < 40);
      if (!up) continue;
      const v = made(at), t = up.start + 0.05, door = up.way.from, eye = { ...at, z: 0 };
      v.place(t, eye, false);
      const top = v.shown().find((x) => x.id === up.id);
      if (!top) { v.dispose(); continue; }
      expect(top.z).toBeCloseTo(w.surface(door.at) + door.climb, 1);
      const on = (door.run + 1) / up.pace, p = along(up.way, door.run + 1).at;
      v.place(up.start + on + 10, eye, false);
      v.place(up.start + on, eye, false);
      const down = v.shown().find((x) => x.id === up.id)!;
      expect(Math.abs(down.z - w.surface(p))).toBeLessThan(0.3);
      v.dispose();
      return;
    }
    throw new Error('nobody comes down any steps');
  });

  it('are many different people, each always the same', () => {
    expect(new Set(Array.from({ length: 60 }, (_, k) => JSON.stringify(figureOf(k)))).size).toBe(60);
    expect(figureOf(7)).toEqual(figureOf(7));
  });
});
