import { describe, it, expect } from 'vitest';
import { meanderLine, sinuosity } from '../../src/gen/meander';
import { makeRng } from '../../src/core/rng';
import { datan2, dcos, dsin } from '../../src/core/dmath';
import { dist, pointAtChainage, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const WIDTH = 150;
const axis: Vec2[] = [];
for (let x = 15000; x >= 0; x -= 50) axis.push({ x, y: 8000 });

const make = (seed = 7, sin = 1.45): Vec2[] =>
  meanderLine(axis, () => WIDTH, makeRng(seed), { sinuosity: sin, tightNear: { x: 7500, y: 7400 }, tightR: 2500 });

describe('meanderLine', () => {
  it('hits target sinuosity', () => {
    for (const seed of [1, 2, 3, 4, 5]) expect(Math.abs(sinuosity(make(seed)) - 1.45)).toBeLessThanOrEqual(0.05);
  });
  it('keeps the axis end points and points about 25 m apart', () => {
    const pts = make();
    expect(pts[0]).toEqual({ x: 15000, y: 8000 });
    expect(pts[pts.length - 1]).toEqual({ x: 0, y: 8000 });
    for (let i = 1; i < pts.length; i++) expect(dist(pts[i - 1], pts[i])).toBeLessThanOrEqual(26);
  });
  it('is smooth', () => {
    const L = polylineLength(make());
    const pts: Vec2[] = [];
    const cl = make();
    for (let s = 0; s <= L; s += 50) pts.push(pointAtChainage(cl, s).pt);
    for (let i = 2; i < pts.length; i++) {
      const a = datan2(pts[i - 1].y - pts[i - 2].y, pts[i - 1].x - pts[i - 2].x);
      const b = datan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      expect(d * (180 / Math.PI)).toBeLessThanOrEqual(25);
    }
  });
  it('never comes within 2x width of itself', () => {
    for (const seed of [1, 2, 3]) {
      const pts = make(seed);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
      let closest = Infinity;
      for (let i = 0; i < pts.length; i++)
        for (let j = i + 1; j < pts.length; j++)
          if (cum[j] - cum[i] > 600) closest = Math.min(closest, dist(pts[i], pts[j]));
      expect(closest).toBeGreaterThanOrEqual(2 * WIDTH);
    }
  });
  it('deterministic', () => {
    expect(JSON.stringify(make(3))).toBe(JSON.stringify(make(3)));
    expect(JSON.stringify(make(3))).not.toBe(JSON.stringify(make(4)));
  });
  it('sinuosity of a straight line is 1', () => {
    expect(sinuosity(axis)).toBeCloseTo(1, 9);
  });
  it('scales to a short axis without throwing', () => {
    const short = axis.filter((p) => p.x <= 3000);
    const pts = meanderLine(short, () => WIDTH, makeRng(1), { sinuosity: 1.45 });
    expect(sinuosity(pts)).toBeGreaterThan(1.15);
    void dcos; void dsin;
  });
});

describe('meanderLine flatness', () => {
  const opts = { sinuosity: 1.45, tightNear: { x: 7500, y: 7400 }, tightR: 2500 };
  it('flatness 1 everywhere changes nothing', () => {
    const a = meanderLine(axis, () => WIDTH, makeRng(3), opts);
    const b = meanderLine(axis, () => WIDTH, makeRng(3), { ...opts, flatness: () => 1 });
    expect(b).toEqual(a);
  });
  it('bends are bigger on the flat half than on the steep half', () => {
    // axis runs from x 15000 (s = 0) to x 0; the upstream half (x > 7500) is steep, the downstream half flat
    for (const seed of [1, 2, 3, 4, 5]) {
      const pts = meanderLine(axis, () => WIDTH, makeRng(seed), { sinuosity: 1.45, flatness: (s) => (s < 7500 ? 0 : 1) });
      const off = (lo: number, hi: number): number => Math.max(...pts.filter((p) => p.x > lo && p.x < hi).map((p) => Math.abs(p.y - 8000)));
      expect(off(1500, 6000), `seed ${seed}`).toBeGreaterThan(1.5 * off(9000, 13500));
    }
  });
});

describe('meanderLine maxOffset', () => {
  it('holds at variation 0 (small maps) too', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const pts = meanderLine(axis, () => WIDTH, makeRng(seed), { sinuosity: 1.45, variation: 0, maxOffset: 400 });
      expect(Math.max(...pts.map((p) => Math.abs(p.y - 8000))), `seed ${seed}`).toBeLessThanOrEqual(400);
    }
  });
});

