import { describe, it, expect } from 'vitest';
import { buildRiverSide } from '../../src/gen/riverside';
import { buildToDistricts } from './helpers';
import { norm, perp } from '../../src/core/geom';
import { dcos, dsin } from '../../src/core/dmath';
import type { Vec2 } from '../../src/core/geom';
import type { WaterBody } from '../../src/model/types';

const SIZE = 4000;
const WIDTH = 100;

/** Legacy bank test: y against the centreline interpolated at x (first crossing). */
function legacyRiverY(cl: Vec2[], x: number): number {
  for (let i = 1; i < cl.length; i++) {
    const a = cl[i - 1], b = cl[i];
    if ((a.x - x) * (b.x - x) <= 0 && a.x !== b.x) return a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
  }
  throw new Error('x outside river');
}

/**
 * A river flowing west along y = 2006, which at x = 2550 loops clockwise (on screen) round a circle
 * of radius 700 about (2200, 1400) and leaves the loop at x = 1850, still heading west. x runs
 * backwards for 350 m on the way up the right side, and the neck between entry and exit is open.
 */
function loopingRiver(): WaterBody {
  const C = { x: 2200, y: 1400 }, R = 700;
  const cl: Vec2[] = [];
  for (let x = SIZE; x > 2550; x -= 50) cl.push({ x, y: 2006 });
  // angles in whole degrees from 60 down to -240, i.e. 60 -> 0 -> -90 -> -180 -> -240 (= 120)
  const deg = Math.PI / 180;
  for (let a = 60; a >= -240; a -= 2) cl.push({ x: C.x + R * dcos(a * deg), y: C.y + R * dsin(a * deg) });
  for (let x = 1800; x >= 0; x -= 50) cl.push({ x, y: 2006 });
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < cl.length; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(cl.length - 1, i + 1)];
    const n = perp(norm({ x: b.x - a.x, y: b.y - a.y }));
    left.push({ x: cl[i].x + n.x * WIDTH / 2, y: cl[i].y + n.y * WIDTH / 2 });
    right.push({ x: cl[i].x - n.x * WIDTH / 2, y: cl[i].y - n.y * WIDTH / 2 });
  }
  return { id: 'river', kind: 'river', centreline: cl, width: cl.map(() => WIDTH), polygon: left.concat(right.reverse()) };
}

describe('buildRiverSide', () => {
  it('splits a looping river correctly', () => {
    const river = loopingRiver();
    const xs = river.centreline.map((p) => p.x);
    expect(xs.some((x, i) => i > 0 && x > xs[i - 1])).toBe(true); // x really does go backwards
    const rs = buildRiverSide(SIZE, river);
    expect(rs.side({ x: 200, y: 200 })).toBe(1);
    expect(rs.side({ x: 200, y: 3800 })).toBe(-1);
    expect(rs.side({ x: 3500, y: 200 })).toBe(1);
    expect(rs.side({ x: 3500, y: 3800 })).toBe(-1);
    // the loop's interior is open to the south through the neck, so it is south bank
    expect(rs.side({ x: 2200, y: 1900 })).toBe(-1);
    expect(rs.side({ x: 2200, y: 1400 })).toBe(-1);
    // inside the loop on its east side: the old function-of-x test says north, the truth is south
    const p = { x: 2800, y: 1500 };
    expect(p.y < legacyRiverY(river.centreline, p.x)).toBe(true);
    expect(rs.side(p)).toBe(-1);
    // just outside the loop is north
    expect(rs.side({ x: 2200, y: 500 })).toBe(1);
    // cells inside the river take the side of the nearer bank
    expect(rs.side({ x: 3500, y: 1965 })).toBe(1);
    expect(rs.side({ x: 3500, y: 2045 })).toBe(-1);
  });

  it('dist is zero on the centreline and ~d at a perpendicular offset d', () => {
    const rs = buildRiverSide(SIZE, loopingRiver());
    for (const d of [0, 50, 300]) {
      expect(Math.abs(rs.dist({ x: 3500, y: 2006 - d }) - d)).toBeLessThanOrEqual(3);
      expect(Math.abs(rs.dist({ x: 500, y: 2006 + d }) - d)).toBeLessThanOrEqual(3);
    }
    // far from the river, and across the loop, the nearest segment is still found
    expect(Math.abs(rs.dist({ x: 3900, y: 2306 }) - 300)).toBeLessThanOrEqual(3);
    expect(Math.abs(rs.dist({ x: 2200, y: 1400 }) - 700)).toBeLessThanOrEqual(3);
  });

  it('real city: side agrees with which bank roads cross', () => {
    const b = buildToDistricts(1, 6000);
    let checked = 0;
    for (const e of b.g.edges) {
      if (e.bridge || e.pts.length === 0) continue;
      const first = b.w.side(e.pts[0]);
      for (const q of e.pts) expect(b.w.side(q), `edge ${e.id}`).toBe(first);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });
});
