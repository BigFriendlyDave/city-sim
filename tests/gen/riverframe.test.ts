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

describe('river frame project on long polylines (bucket index)', () => {
  /** The nearest segment by a plain scan in order (ties to the first), as project() was before its index. */
  function scan(pts: Vec2[], q: Vec2, sign: 1 | -1): { s: number; d: number } {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.sqrt((pts[i].x - pts[i - 1].x) ** 2 + (pts[i].y - pts[i - 1].y) ** 2));
    let best = Infinity, bs = 0, side = 1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = q.x - (a.x + dx * t), ey = q.y - (a.y + dy * t), d2 = ex * ex + ey * ey;
      if (d2 < best) { best = d2; bs = cum[i] + (cum[i + 1] - cum[i]) * t; side = (q.x - a.x) * dy - (q.y - a.y) * dx >= 0 ? 1 : -1; }
    }
    return { s: bs, d: Math.sqrt(best) * side * sign };
  }
  it('gives exactly the plain scan result for real rivers, on and off the map', async () => {
    const { generateTerrain } = await import('../../src/gen/terrain');
    const { generateWater } = await import('../../src/gen/water');
    for (const [seed, size] of [[1, 15000], [8, 15000], [3, 4000]]) {
      const t = generateTerrain(seed, size);
      const river = generateWater(seed, t).bodies.find((b) => b.id === 'river')!;
      for (const sign of [1, -1] as const) {
        const f = makeRiverFrame(river.centreline, sign);
        let x = seed * 7919;
        const rnd = (): number => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
        for (let k = 0; k < 3000; k++) {
          const q = { x: (rnd() * 1.4 - 0.2) * size, y: (rnd() * 1.4 - 0.2) * size };
          expect(f.project(q)).toEqual(scan(river.centreline, q, sign));
        }
        // and on the centreline's own vertices (ties between the two segments meeting there)
        for (const q of river.centreline) expect(f.project(q)).toEqual(scan(river.centreline, q, sign));
      }
    }
  }, 60000);
});
