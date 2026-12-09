import { describe, it, expect } from 'vitest';
import { makeRiverFrame } from '../../src/gen/riverframe';
import { dist } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

/** A curved polyline: a quarter-and-a-bit arc of radius 3 km, 50 m steps, heading east then turning south. */
function arc(): Vec2[] {
  const pts: Vec2[] = [];
  const R = 3000, c = { x: 2000, y: 5000 };
  const n = Math.ceil((R * 2) / 50);
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (2 * i) / n; // starts at the top of the circle, sweeps clockwise on screen (y down)
    pts.push({ x: c.x + R * Math.cos(a), y: c.y + R * Math.sin(a) });
  }
  return pts;
}

describe('river frame', () => {
  const pts = arc();

  it('project/pointAt round-trip within 1 m on a curved polyline', () => {
    const f = makeRiverFrame(pts, 1);
    expect(f.length).toBeGreaterThan(5900);
    for (let s = 0; s <= f.length; s += 137) {
      const p = f.pointAt(s);
      const q = f.project(p);
      expect(Math.abs(q.s - s)).toBeLessThanOrEqual(1);
      expect(Math.abs(q.d)).toBeLessThanOrEqual(1);
      // off the line along the normal, the chainage still round-trips
      const off = { x: p.x + f.normalAt(s).x * 200, y: p.y + f.normalAt(s).y * 200 };
      const r = f.project(off);
      expect(Math.abs(r.s - s)).toBeLessThanOrEqual(1);
      expect(Math.abs(r.d - 200)).toBeLessThanOrEqual(1);
    }
  });

  it('tangent is unit and downstream; normal is unit and perpendicular', () => {
    const f = makeRiverFrame(pts, 1);
    for (let s = 25; s < f.length; s += 211) {
      const t = f.tangentAt(s), n = f.normalAt(s);
      expect(Math.hypot(t.x, t.y)).toBeCloseTo(1, 9);
      expect(Math.hypot(n.x, n.y)).toBeCloseTo(1, 9);
      expect(t.x * n.x + t.y * n.y).toBeCloseTo(0, 9);
      const ahead = f.pointAt(s + 10), here = f.pointAt(s);
      expect((ahead.x - here.x) * t.x + (ahead.y - here.y) * t.y).toBeGreaterThan(9);
    }
    // starts heading east
    expect(f.tangentAt(0).x).toBeGreaterThan(0.99);
  });

  it('normalAt flips with cityNormalSign; +1 is the left of travel', () => {
    const a = makeRiverFrame(pts, 1), b = makeRiverFrame(pts, -1);
    for (let s = 0; s <= a.length; s += 300) {
      const na = a.normalAt(s), nb = b.normalAt(s);
      expect(na.x).toBeCloseTo(-nb.x, 12);
      expect(na.y).toBeCloseTo(-nb.y, 12);
    }
    // heading east (y down), the left of travel is north: negative y
    expect(a.normalAt(0).y).toBeLessThan(-0.99);
  });

  it('project(p).d has the sign of the side p is on', () => {
    // the arc bends clockwise on screen: its centre is to the right of travel
    const centre = { x: 2000, y: 5000 };
    for (const sign of [1, -1] as const) {
      const f = makeRiverFrame(pts, sign);
      for (let s = 100; s < f.length - 100; s += 400) {
        const p = f.pointAt(s), n = f.normalAt(s);
        const cityP = { x: p.x + n.x * 300, y: p.y + n.y * 300 };
        const farP = { x: p.x - n.x * 300, y: p.y - n.y * 300 };
        expect(f.project(cityP).d).toBeGreaterThan(0);
        expect(f.project(farP).d).toBeLessThan(0);
      }
      // the centre of the bend lies right of travel: on the city side only when the city bank is the right (-1)
      expect(Math.sign(f.project(centre).d)).toBe(-sign);
      expect(dist(centre, f.pointAt(f.project(centre).s))).toBeCloseTo(3000, 0);
    }
  });

  it('throws on degenerate input', () => {
    expect(() => makeRiverFrame([], 1)).toThrow();
    expect(() => makeRiverFrame([{ x: 1, y: 2 }], 1)).toThrow();
    expect(() => makeRiverFrame([{ x: 1, y: 2 }, { x: 1, y: 2 }, { x: 1, y: 2 }], -1)).toThrow();
  });
});
