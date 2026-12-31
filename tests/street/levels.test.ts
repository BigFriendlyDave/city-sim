import { beforeAll, describe, expect, it } from 'vitest';
import { bbox, dist, pointAtChainage, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { carsOn } from '../../src/street/cars';
import { FINE, surfaceAt } from '../../src/street/cuttings';
import { GROUND_STEP, uncut } from '../../src/street/ground';
import { FRONT, ROOF, frontAt, halfWide, hallPoint } from '../../src/street/hall';
import { buildScene } from '../../src/street/scene';
import { relay } from '../../src/street/termini';
import { viewpointAt } from '../../src/street/walk';

let made: City, city: City, hall: RailNode;
beforeAll(() => {
  made = generateCity(655, { size: 15000 });
  const laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges } };
  hall = city.rail.nodes.find((n) => n.hall?.grades)!;
}, 120_000);

describe('a big station on a slope', () => {
  it('stands on ground made level at a middle height', () => {
    expect(hall.station!.name).toBe('Burnhead Central');
    const m = hall.hall!.lanes.length, w = halfWide(m), at: Vec2[] = [], front = hall.hall!.side * (frontAt(m) + FRONT.ramp);
    for (let x = -ROOF; x <= ROOF; x += 3) for (let y = -w; y <= w; y += 3) at.push(hallPoint(hall, x, y));
    for (let x = -FRONT.half; x <= FRONT.half; x += 2) at.push(hallPoint(hall, x, front));
    const was = at.map((p) => uncut(made, p)), is = at.map((p) => surfaceAt(city, p)), z = is[0];
    expect(Math.max(...was) - Math.min(...was)).toBeGreaterThan(3);
    for (const h of is) expect(h).toBeCloseTo(z, 6);
    expect(z).toBeGreaterThan(Math.min(...was));
    expect(z).toBeLessThan(Math.max(...was));
  });

  it('leaves the streets, the buildings and the parked cars as they were', () => {
    let changed = 0;
    for (let x = -300; x <= 300; x += 5) for (let y = -300; y <= 300; y += 5) { const p = { x: hall.x + x, y: hall.y + y }; if (Math.abs(uncut(city, p) - uncut(made, p)) > 0.01) changed++; }
    expect(changed).toBeGreaterThan(200);
    const near = (p: Vec2): boolean => dist(p, hall) < 500;
    for (const p of made.plots) if (p.type !== 'gap_site') for (const q of p.footprint) if (near(q)) expect(uncut(city, q)).toBe(uncut(made, q));
    for (const e of made.roads.edges) if (e.cls !== 'footpath' && e.pts.some(near)) for (let s = 0; s <= polylineLength(e.pts); s += 4) {
      const { pt, dir } = pointAtChainage(e.pts, s);
      for (const o of [-1, 0, 1]) { const q = { x: pt.x - dir.y * o * e.width / 2, y: pt.y + dir.x * o * e.width / 2 }; expect(uncut(city, q)).toBe(uncut(made, q)); }
    }
    for (const s of made.streets) if (s.line.some(near)) expect(carsOn(city, s)).toEqual(carsOn(made, s));
  });

  it('has tracks that ease back to the ground, no steeper by much than it was, and banks without a step', () => {
    for (const { edge } of hall.hall!.lanes) {
      const e = city.rail.edges.find((x) => x.id === edge)!, pts = e.a === hall.id ? e.pts : [...e.pts].reverse(), len = Math.min(400, polylineLength(pts)), h = (s: number, c: City): number => uncut(c, pointAtChainage(pts, s).pt);
      let more = 0;
      for (let s = 0; s + 10 <= len; s += 2) {
        const added = h(s + 10, city) - h(s + 10, made) - h(s, city) + h(s, made);
        if (s > 105) expect(Math.abs(added)).toBeLessThan(0.7);
        more = h(s + 10, city) - h(s + 10, made);
      }
      expect(Math.abs(more)).toBeLessThan(0.001);
    }
    for (let x = -150; x <= 150; x += 1.5) for (let y = -150; y <= 150; y += 1.5) {
      const p = { x: hall.x + x, y: hall.y + y }, q = { x: p.x + 0.5, y: p.y };
      expect(Math.abs(uncut(city, p) - uncut(city, q))).toBeLessThan(0.5);
    }
  });

  it('is drawn without a gap between the finer ground and the rest', () => {
    const { ground: g } = buildScene(city, { pos: hall }, 200), fine = new Map(g.fine!.map((f) => [f.j * g.n + f.i, f.z])), N = FINE + 1;
    expect(fine.size).toBeGreaterThan(100);
    /** The heights along a cell's near or far side: k its place, `far` the side, `up` across j rather than i. */
    const side = (i: number, j: number, far: boolean, up: boolean): number[] => {
      const f = fine.get(j * g.n + i), k = Array.from({ length: N }, (_, a) => a), c = (a: number, b: number): number => g.z[(j + b) * g.n + i + a], e = far ? 1 : 0;
      return f ? k.map((a) => (up ? f[a * N + e * FINE] : f[e * FINE * N + a])) : k.map((a) => (up ? c(e, 0) + ((c(e, 1) - c(e, 0)) * a) / FINE : c(0, e) + ((c(1, e) - c(0, e)) * a) / FINE));
    };
    for (let j = 0; j + 2 < g.n; j++) for (let i = 0; i + 2 < g.n; i++) for (const up of [true, false]) {
      const a = side(i, j, true, up), b = up ? side(i + 1, j, false, up) : side(i, j + 1, false, up);
      a.forEach((z, k) => expect(Math.abs(z - b[k])).toBeLessThan(0.002));
    }
    expect(GROUND_STEP).toBe(g.step);
  });

  it('is walked to up or down its path', () => {
    const path = city.roads.edges.find((e) => e.cls === 'footpath' && dist(e.pts[1], hall.hall!.gate) < 0.01)!, b = bbox(path.pts);
    expect(b.maxX - b.minX + b.maxY - b.minY).toBeGreaterThan(5);
    const len = polylineLength(path.pts), eye = (s: number): number => viewpointAt(city, pointAtChainage(path.pts, s).pt, 1)!.z;
    for (let s = 3; s + 2 < len; s += 2) expect(Math.abs(eye(s + 2) - eye(s))).toBeLessThan(0.3);
    expect(projectToPolyline(path.pts, hall.hall!.gate).dist).toBeLessThan(0.01);
    const ramp = city.roads.edges.find((e) => e.within && dist(e.pts[0], hall.hall!.gate) < 0.01)!;
    expect(ramp.within!.level[0]).toBeCloseTo(surfaceAt(city, hall.hall!.gate), 6);
  });
});
