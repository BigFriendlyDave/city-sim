import { describe, it, expect } from 'vitest';
import { routeCurved, minRadius, resample } from '../../src/gen/router';
import type { RouteOpts } from '../../src/gen/router';
import { dcos, dsin } from '../../src/core/dmath';
import { dist, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const free = (a: Vec2, b: Vec2): number => dist(a, b);

/** Cost that samples the segment every 10 m and applies `f` to each sample (Infinity = forbidden). */
function sampled(f: (p: Vec2) => number) {
  return (a: Vec2, b: Vec2): number => {
    const d = dist(a, b);
    const n = Math.max(1, Math.ceil(d / 10));
    let k = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const m = f({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      if (m === Infinity) return Infinity;
      k += m;
    }
    return d * (k / (n + 1));
  };
}

const must = (r: Vec2[] | null): Vec2[] => {
  expect(r).not.toBeNull();
  return r as Vec2[];
};

describe('routeCurved', () => {
  it('straight when free', () => {
    const p = must(routeCurved({ x: 0, y: 0 }, { x: 5000, y: 0 }, { minRadius: 400, cost: free }));
    expect(polylineLength(p)).toBeLessThanOrEqual(5010);
    expect(minRadius(p)).toBeGreaterThanOrEqual(400 * 0.95);
    expect(dist(p[0], { x: 0, y: 0 })).toBeLessThan(1);
    expect(dist(p[p.length - 1], { x: 5000, y: 0 })).toBeLessThan(1);
  });

  it('respects minRadius on a forced U-turn', () => {
    const start = { x: 0, y: 0 };
    const goal = { x: 0, y: 1200 };
    const p = must(routeCurved(start, goal, { minRadius: 400, startHeading: 0, endHeading: Math.PI, cost: free }));
    expect(minRadius(p)).toBeGreaterThanOrEqual(380);
    expect(dist(p[0], start)).toBeLessThan(1);
    expect(dist(p[p.length - 1], goal)).toBeLessThan(1);
    // leaves eastwards, arrives westwards
    expect(p[2].x).toBeGreaterThan(p[0].x);
    expect(p[p.length - 3].x).toBeGreaterThan(p[p.length - 1].x);
  });

  it('avoids forbidden cells', () => {
    const cost = sampled((q) => (Math.abs(q.x - 2000) < 30 && (q.y < 1500 || q.y > 1700) ? Infinity : 1));
    const p = must(routeCurved({ x: 0, y: 1600 }, { x: 4000, y: 1600 }, { minRadius: 400, cost }));
    expect(minRadius(p)).toBeGreaterThanOrEqual(380);
    for (const q of p) expect(Math.abs(q.x - 2000) < 30 && (q.y < 1500 || q.y > 1700)).toBe(false);
    expect(p.some((q) => Math.abs(q.x - 2000) < 50)).toBe(true);
  });

  it('prefers cheaper ground', () => {
    const inBand = (q: Vec2): boolean => q.x >= 2000 && q.x <= 3000 && q.y > -1500 && q.y < 1500;
    const cost = sampled((q) => (inBand(q) ? 3 : 1));
    const p = must(routeCurved({ x: 0, y: 0 }, { x: 5000, y: 0 }, { minRadius: 400, cost }));
    const r = resample(p, 10);
    let inside = 0;
    for (let i = 1; i < r.length; i++) if (inBand(r[i])) inside += dist(r[i - 1], r[i]);
    expect(inside).toBeLessThan(0.3 * 1000);
  });

  it('returns null when walled off', () => {
    const cost = sampled((q) => (Math.abs(q.x - 2000) < 30 ? Infinity : 1));
    expect(routeCurved({ x: 0, y: 0 }, { x: 4000, y: 0 }, { minRadius: 400, cost, maxExpand: 20_000 })).toBeNull();
  });

  it('returns null when maxExpand is hit', () => {
    expect(routeCurved({ x: 0, y: 0 }, { x: 5000, y: 3000 }, { minRadius: 400, cost: free, maxExpand: 5 })).toBeNull();
  });

  it('deterministic', () => {
    const cost = sampled((q) => 1 + 0.5 * (dsin(q.x / 700) * dcos(q.y / 500) + 1));
    const o: RouteOpts = { minRadius: 400, cost };
    const a = routeCurved({ x: 0, y: 0 }, { x: 4000, y: 2500 }, o);
    const b = routeCurved({ x: 0, y: 0 }, { x: 4000, y: 2500 }, o);
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
  });

  it('fast enough', () => {
    const t0 = performance.now();
    const p = must(routeCurved({ x: 0, y: 0 }, { x: 15000, y: 2000 }, { minRadius: 400, step: 100, headings: 32, cost: free }));
    expect(performance.now() - t0).toBeLessThan(250);
    expect(minRadius(p)).toBeGreaterThanOrEqual(380);
  });

  it('tight radius turns through a wall gap', () => {
    const cost = sampled((q) => (Math.abs(q.x - 1000) < 30 && Math.abs(q.y - 1000) > 150 ? Infinity : 1));
    const p = must(routeCurved({ x: 0, y: 0 }, { x: 2000, y: 2000 }, { minRadius: 150, cost }));
    expect(minRadius(p)).toBeGreaterThanOrEqual(150 * 0.95);
  });

  it('never returns null for fixed headings in free space (sweep)', () => {
    const bad: string[] = [];
    for (const R of [150, 200, 300, 400]) {
      for (const D of [1000, 2000, 3000, 6000]) {
        for (let i = 0; i < 12; i++) {
          const bearing = (i * 2 * Math.PI) / 12 + 0.1;
          const sh = bearing + ((i % 5) - 2) * 0.3;
          const eh = bearing + (((i * 3) % 5) - 2) * 0.3;
          const goal = { x: D * dcos(bearing), y: D * dsin(bearing) };
          const p = routeCurved({ x: 0, y: 0 }, goal, { minRadius: R, startHeading: sh, endHeading: eh, cost: free });
          const tag = `R${R} D${D} i${i}`;
          if (!p) { bad.push(tag + ' null'); continue; }
          if (minRadius(p, 25) < R * 0.99) bad.push(`${tag} radius ${minRadius(p, 25)}`);
          if (dist(p[0], { x: 0, y: 0 }) > 1e-6 || dist(p[p.length - 1], goal) > 1e-6) bad.push(tag + ' ends');
          const n = p.length;
          const wrap = (x: number) => { const m = ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); return Math.min(m, 2 * Math.PI - m); };
          const lead = wrap(Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x) - sh);
          const trail = wrap(Math.atan2(p[n - 1].y - p[n - 2].y, p[n - 1].x - p[n - 2].x) - eh);
          const near = (x: number) => x < 0.02;
          if (!near(lead) || !near(trail)) bad.push(`${tag} tangent ${lead} ${trail}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('fails fast on an unreachable 15 km goal', () => {
    const cost = sampled((q) => (Math.abs(q.x - 7000) < 30 ? Infinity : 1));
    let calls = 0;
    const t0 = performance.now();
    const r = routeCurved({ x: 0, y: 0 }, { x: 15000, y: 0 }, { minRadius: 400, cost: (a, b) => { calls++; return cost(a, b); } });
    expect(r).toBeNull();
    expect(performance.now() - t0).toBeLessThan(200);
    expect(calls).toBeLessThan(150_000);
  });

  it('only passes move-length segments to cost, so sparse sampling cannot skip a band', () => {
    const inBand = (q: Vec2): boolean => Math.abs(q.x - 1000) < 30 && Math.abs(q.y) < 600;
    const sparse = (a: Vec2, b: Vec2): number => {
      if (dist(a, b) > 200) throw new Error('segment longer than a move');
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      return inBand(a) || inBand(m) || inBand(b) ? Infinity : dist(a, b);
    };
    const p = must(routeCurved({ x: 0, y: 0 }, { x: 2000, y: 0 }, { minRadius: 400, startHeading: 0, endHeading: 0, cost: sparse }));
    expect(resample(p, 5).filter(inBand)).toEqual([]);
  });

  it('calls cost a bounded number of times', () => {
    let calls = 0;
    routeCurved({ x: 0, y: 0 }, { x: 15000, y: 0 }, { minRadius: 400, cost: (a, b) => { calls++; return dist(a, b); } });
    expect(calls).toBeLessThan(5000);
  });

  describe('heuristic option', () => {
    // a wall at x = 1500 with a gap at y in [1500, 1700]: the straight line to the goal is a poor guide
    const wall = (q: Vec2): number => (Math.abs(q.x - 1500) < 40 && !(q.y > 1500 && q.y < 1700) ? Infinity : 1);
    const run = (extra: Partial<RouteOpts>): { path: Vec2[]; calls: number } => {
      let calls = 0;
      const c = sampled(wall);
      const path = must(routeCurved({ x: 0, y: 0 }, { x: 3000, y: 0 }, {
        minRadius: 300, maxExpand: 400_000, cost: (a, b) => { calls++; return c(a, b); }, ...extra,
      }));
      return { path, calls };
    };
    // straight-line distance via the middle of the gap: never above the true remaining cost
    const viaGap = (p: Vec2): number => (p.x < 1500 ? dist(p, { x: 1500, y: 1600 }) + dist({ x: 1500, y: 1600 }, { x: 3000, y: 0 }) : dist(p, { x: 3000, y: 0 }));

    it('leaves the result unchanged when omitted or no better than the straight line', () => {
      const plain = run({});
      expect(run({ heuristic: () => 0 }).path).toEqual(plain.path);
      expect(run({ heuristic: (p) => 0.5 * dist(p, { x: 3000, y: 0 }) }).path).toEqual(plain.path);
    });

    it('with an admissible heuristic keeps the cost and expands far less', () => {
      const plain = run({});
      const guided = run({ heuristic: viaGap });
      const len = (r: { path: Vec2[] }): number => polylineLength(r.path);
      expect(len(guided)).toBeLessThanOrEqual(len(plain) * 1.02);
      expect(guided.calls).toBeLessThan(plain.calls * 0.5);
      expect(minRadius(guided.path)).toBeGreaterThanOrEqual(0.95 * 300);
    });
  });
});

describe('minRadius', () => {
  it('measures a circular arc', () => {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 90; i++) pts.push({ x: 500 * dsin((i * Math.PI) / 180), y: 500 * dcos((i * Math.PI) / 180) });
    expect(Math.abs(minRadius(pts) - 500)).toBeLessThan(5);
  });
  it('flags a right angle', () => {
    expect(minRadius([{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }])).toBeLessThan(60);
  });
  it('is infinite on a straight line', () => {
    expect(minRadius([{ x: 0, y: 0 }, { x: 500, y: 0 }])).toBe(Infinity);
    expect(minRadius([{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 900, y: 0 }])).toBe(Infinity);
  });
});

describe('resample', () => {
  it('keeps both ends and spaces points', () => {
    const r = resample([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 105 }], 25);
    expect(r[0]).toEqual({ x: 0, y: 0 });
    expect(r[r.length - 1]).toEqual({ x: 100, y: 105 });
    expect(dist(r[1], r[0])).toBeCloseTo(25, 6);
    expect(r.length).toBe(10);
  });
});
