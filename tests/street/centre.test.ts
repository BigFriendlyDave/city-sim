import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { dist } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City } from '../../src/model/types';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import { buildScene, standOf } from '../../src/street/scene';
import { lookOf } from '../../src/street/looks';
import type { Scene, SceneBuilding } from '../../src/street/types';

/** A centre on level ground and one across a hill (12 m from side to side). */
const cases = [[7, 6000], [11, 8000]].map(([seed, size]) => {
  const city = generateCity(seed, { size }), plot = city.plots.find((p) => p.type === 'shopping_centre')!;
  const F = plot.footprint, scene = buildScene(city, { pos: { x: (F[0].x + F[2].x) / 2, y: (F[0].y + F[2].y) / 2 } }, 90);
  return { city, plot, scene, bd: scene.buildings.find((b) => b.plotId === plot.id)! };
});
const toWall = (F: Vec2[], p: Vec2): { side: number; s: number; off: number } => {
  let best = { side: -1, s: 0, off: Infinity };
  F.forEach((a, side) => {
    const b = F[(side + 1) % F.length], len = dist(a, b), s = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len;
    const off = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / len;
    if (s > -0.01 && s < len + 0.01 && off < best.off) best = { side, s, off };
  });
  return best;
};

describe('the shopping centre', () => {
  it('has an entrance in the middle of each side, and a window for each of its shops', () => {
    for (const { city, plot, bd } of cases) {
      const c = bd.centre!, F = bd.footprint;
      expect(bd.sign).toBe(plot.address.name);
      expect(c.ways.map((w) => toWall(F, w.a).side).sort()).toEqual([0, 1, 2, 3]);
      expect([...new Set(c.units.map((u) => u.name))].sort()).toEqual(city.businesses.filter((b) => b.plotId === plot.id).map((b) => b.name).sort());
      // on the walls, facing out, and nothing over anything else
      const spans: [number, number][][] = F.map(() => []);
      for (const u of [...c.ways, ...c.units]) {
        const a = toWall(F, u.a), b = toWall(F, u.b);
        expect(a.off + b.off).toBeLessThan(1e-6);
        expect(a.side).toBe(b.side);
        spans[a.side].push([a.s, b.s]);
        expect(dist(u.a, u.b)).toBeGreaterThan(5);
        const mid = { x: (F[0].x + F[2].x) / 2, y: (F[0].y + F[2].y) / 2 };
        expect((u.a.x - mid.x) * u.n.x + (u.a.y - mid.y) * u.n.y).toBeGreaterThan(0);
      }
      for (const [i, l] of spans.entries()) {
        l.sort((x, y) => x[0] - y[0]);
        l.forEach(([s0, s1], k) => { expect(s1).toBeGreaterThan(s0); expect(s0).toBeGreaterThan(k ? l[k - 1][1] - 1e-6 : 0.2); });
        expect(l[l.length - 1][1]).toBeLessThan(dist(F[i], F[(i + 1) % F.length]) - 0.2);
      }
    }
  });

  it('has the same shop on both sides of each corner', () => {
    for (const { bd } of cases) {
      const { units } = bd.centre!, F = bd.footprint;
      for (const p of F) {
        const by = units.filter((u) => Math.min(dist(u.a, p), dist(u.b, p)) < 1);
        expect(by).toHaveLength(2);
        expect(toWall(F, by[0].a).side).not.toBe(toWall(F, by[1].a).side);
        const [a, b] = by.map(({ name, trade, paint, ink, serif, turn }) => ({ name, trade, paint, ink, serif, turn }));
        expect(a).toEqual(b);
      }
      // and no other has two windows
      expect(units.length).toBe(new Set(units.map((u) => u.name)).size + F.length);
    }
  });

  it('stands each window and entrance on its own ground, under the eaves', () => {
    let most = 0;
    for (const { bd } of cases) {
      const c = bd.centre!, eaves = bd.base + bd.plinth + bd.height, all = [...c.ways, ...c.units];
      for (const u of all) {
        expect(u.floor).toBeGreaterThanOrEqual(u.foot);
        expect(u.floor - u.foot).toBeLessThan(2.5);
        expect(u.floor + 7.1).toBeLessThan(eaves);
      }
      most = Math.max(most, Math.max(...all.map((u) => u.floor)) - Math.min(...all.map((u) => u.floor)));
    }
    expect(most).toBeGreaterThan(8);
  });

  it('is the same from any viewpoint, and leaves the building as it was for what is placed round it', () => {
    for (const { city, plot, bd } of cases) {
      const again = buildScene(city, { pos: plot.footprint[1] }, 120).buildings.find((b) => b.plotId === plot.id)!;
      expect(again.centre).toEqual(bd.centre);
      expect(lookOf(city, plot)!.doors.length).toBe(1);
      expect(standOf(city, plot, lookOf(city, plot)!).floor).toBeCloseTo(bd.base + bd.plinth, 9);
    }
  });

  it('is the only sort of building with one', () => {
    for (const { city, scene } of cases) {
      const type = new Map((city as City).plots.map((p) => [p.id, p.type]));
      for (const b of scene.buildings) expect(b.centre !== null).toBe(type.get(b.plotId) === 'shopping_centre');
    }
  });

  it('is drawn with every name reading left to right, no house door, and paving on the ground under the pavement', () => {
    for (const { scene, bd } of cases) {
      const only: Scene = { ...scene, buildings: [bd as SceneBuilding], markers: [] };
      const g = sceneToObject(THREE, only), meshes = g.children as THREE.Mesh[];
      const names = meshes.filter((m) => m.userData.board);
      expect(names.map((m) => m.userData.text as string).sort()).toEqual([...bd.centre!.units.map((u) => u.name), ...bd.centre!.ways.map(() => bd.sign)].sort());
      for (const m of names) {
        const p = m.geometry.getAttribute('position'), n = m.geometry.getAttribute('normal');
        const along = { x: p.getX(1) - p.getX(0), y: p.getZ(1) - p.getZ(0) }, at = { x: p.getX(0), y: p.getZ(0) };
        const side = toWall(bd.footprint, at).side, w = bd.centre!.ways.find((v) => toWall(bd.footprint, v.a).side === side)!;
        expect(n.count).toBe(4);
        // the viewer's right, facing the wall
        expect(along.x * w.n.y - along.y * w.n.x).toBeGreaterThan(0);
      }
      const paving = meshes.filter((m) => m.userData.kind === 'paving');
      expect(paving.length).toBe(1);
      expect(paving[0].castShadow).toBe(false);
      expect(paving[0].geometry.getIndex()!.count / 6).toBe(bd.centre!.paving.reduce((s, q) => s + (q.along - 1) * (q.pts.length / q.along - 1), 0));
      disposeObject(g);
    }
  });
});
