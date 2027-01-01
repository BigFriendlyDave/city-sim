import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { figureOf, makeWalkers } from '../../src/map/walkers3d';
import type { City } from '../../src/model/types';
import { furnitureOf } from '../../src/street/furniture';
import { PLATFORM, platformsOf } from '../../src/street/platforms';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import { along, lasts, progress, walkersNear } from '../../src/street/walkers';

let city: City;
beforeAll(() => { city = generateCity(433, { size: 15000 }); }, 120_000);
const noon = (t: number) => ({ t, minute: 780, runs: false });
const made = (at: { x: number; y: number }) => { const v = makeWalkers(THREE, city); v.street(buildScene(city, { pos: at } as never)); return v; };

describe('people drawn', () => {
  it('stand on the pavement with a foot down, clear of each other', () => {
    const at = city.centre, v = made(at), feet: number[] = [];
    v.place(noon(5000), { ...at, z: 0 }, false);
    const shown = v.shown();
    expect(shown.length).toBeGreaterThan(3);
    // where many meet at once some may brush by
    const close = shown.flatMap((a) => shown.filter((b) => a.id < b.id && dist(a.at, b.at) < 0.3));
    expect(close.length / shown.length).toBeLessThan(0.05);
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

  it('go smoothly, and come and go only at doors or far off', () => {
    const at = city.centre, v = made(at), ends = new Map<string, [number, number]>();
    let was = new Map<string, { x: number; y: number }>(), n = 0;
    for (let k = 0; k < 600; k++) {
      const t = 5000 + k / 20;
      if (k % 10 === 0) for (const x of walkersNear(worldOf(city), at, 95, noon(t))) ends.set(x.id, [x.start, x.start + lasts(x)]);
      v.place(noon(t), { ...at, z: 0 }, false);
      const now = new Map(v.shown().map((p) => [p.id, p.at]));
      for (const [id, p] of now) { const o = was.get(id); if (o) { n++; expect(dist(o, p)).toBeLessThan(0.2); } }
      const near = (p: { x: number; y: number }): boolean => dist(p, at) < 45 && dist(p, at) > 1.5;
      if (k) for (const [id, p] of now) if (!was.has(id) && near(p)) expect(Math.abs(ends.get(id)![0] - t)).toBeLessThan(0.7);
      for (const [id, p] of was) if (!now.has(id) && near(p)) expect(Math.abs(ends.get(id)![1] - t)).toBeLessThan(0.7);
      was = now;
    }
    expect(n).toBeGreaterThan(2000);
    v.dispose();
  });

  it('stand on the platforms of a station', () => {
    const laid = relay(city), own: City = { ...city, rail: laid.rail, roads: laid.roads, generated: { edges: city.rail.edges }, transit: relayTransit(city.transit!, laid.swaps) };
    const n = own.rail.nodes.find((x) => x.hall)!, v = makeWalkers(THREE, own), on = platformsOf(worldOf(own), n.id);
    v.street(buildScene(own, { pos: n } as never));
    v.place({ t: 5000, minute: 1038, runs: false }, { x: n.x, y: n.y, z: 0 }, false);
    const up = v.shown().flatMap((p) => on.flatMap((f) => { const q = projectToPolyline(f.pts, p.at); return q.dist > PLATFORM.near && q.dist < PLATFORM.far && q.s > 2 && q.s < 70 ? [{ z: p.z, low: Math.min(...f.z), high: Math.max(...f.z) }] : []; }));
    expect(up.length).toBeGreaterThan(5);
    for (const p of up) { expect(p.z).toBeGreaterThan(p.low + PLATFORM.top - 0.2); expect(p.z).toBeLessThan(p.high + PLATFORM.top + 0.2); }
    v.dispose();
  });

  it('come down the steps of their door', () => {
    const w = worldOf(city), stairs = city.plots.filter((p) => p.type === 'terrace' || p.type === 'tenement');
    for (let k = 0; k < stairs.length; k += 97) {
      const at = stairs[k].footprint[0], up = walkersNear(w, at, 40, noon(5000)).find((x) => x.way.from!.climb > 0.3 && dist(x.way.from!.at, at) < 40);
      if (!up) continue;
      const v = made(at), t = up.start + 0.05, door = up.way.from!, eye = { ...at, z: 0 };
      v.place(noon(t), eye, false);
      const top = v.shown().find((x) => x.id === up.id);
      if (!top) { v.dispose(); continue; }
      expect(top.z).toBeCloseTo(w.surface(door.at) + door.climb, 1);
      const on = (door.run + 1) / up.pace, p = along(up.way, door.run + 1).at;
      v.place(noon(up.start + on + 10), eye, false);
      v.place(noon(up.start + on), eye, false);
      const down = v.shown().find((x) => x.id === up.id)!;
      expect(Math.abs(down.z - w.surface(p))).toBeLessThan(0.3);
      v.dispose();
      return;
    }
    throw new Error('nobody comes down any steps');
  });

  it('sit down on a bench and get up again', () => {
    const w = worldOf(city), paths = city.roads.edges.filter((e) => e.cls === 'footpath' && furnitureOf(w, e).benches.length > 0);
    for (const e of paths) {
      const at = furnitureOf(w, e).benches[0].at, x = walkersNear(w, at, 60, noon(5000)).find((q) => progress(q, 5000).stop?.seat && dist(progress(q, 5000).stop!.seat!, at) < 60);
      if (!x) continue;
      const stop = x.way.stops[0], from = x.start + stop.at / x.pace, v = made(at), eye = { x: at.x + 5, y: at.y + 5, z: 0 };
      const doing = (t: number) => { v.place(noon(t), eye, false); return v.shown().find((q) => q.id === x.id)!; };
      expect(doing(from - 2).doing).toBe('walk');
      const there = doing(from + 20);
      expect(there.doing).toBe('sit');
      expect(Math.min(dist(there.at, stop.seat!), dist(there.at, stop.other!))).toBeLessThan(0.05);
      expect(doing(from + stop.secs + 2).doing).toBe('walk');
      v.dispose();
      return;
    }
    throw new Error('nobody sits anywhere');
  }, 30_000);

  it('are many different people, each always the same', () => {
    expect(new Set(Array.from({ length: 60 }, (_, k) => JSON.stringify(figureOf(k)))).size).toBe(60);
    expect(figureOf(7)).toEqual(figureOf(7));
  });
});
