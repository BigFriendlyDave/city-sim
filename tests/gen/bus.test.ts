import { describe, it, expect, beforeAll } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { busCount, busLines, busRoads } from '../../src/gen/transit/bus';
import type { BusLine } from '../../src/gen/transit/bus';
import { datan2 } from '../../src/core/dmath';
import type { Vec2 } from '../../src/core/geom';

interface Case { what: string; p: Pipeline; k: number; full: boolean; lines: BusLine[]; roads: Set<number> }
const cases: Case[] = [];
const pipe = (seed: number, size: number): Pipeline => runPipeline(seed, { size, until: 'units' }) as Pipeline;

beforeAll(() => {
  for (const [s, z] of [[1, 15000], [8, 15000], [1, 4000], [4, 6000], [5, 3000]]) {
    const p = pipe(s, z);
    cases.push({ what: `${s}@${z}`, p, k: z / 15000, full: z >= 15000, lines: busLines(s, p), roads: busRoads(p.g) });
  }
}, 1_200_000);

const DEG = 180 / Math.PI;
const node = (p: Pipeline, id: number): Vec2 => p.g.nodes[id];
const toC = (p: Pipeline, id: number): number => Math.hypot(node(p, id).x - p.centre.x, node(p, id).y - p.centre.y);
/** Compass bearing from the centre, clockwise from north (y grows southward). */
const compass = (p: Pipeline, id: number): number => {
  const q = node(p, id);
  const b = datan2(q.x - p.centre.x, -(q.y - p.centre.y)) * DEG;
  return b < 0 ? b + 360 : b;
};
const kk = (c: Case): number => Math.max(c.k, 0.5);

describe('bus roads', () => {
  it('busCount', () => {
    expect(busCount(1)).toEqual({ min: 30, max: 60 });
    expect(busCount(0.2)).toEqual({ min: 3, max: 3 });
    expect(busCount(0.4)).toEqual({ min: 5, max: 10 });
  });

  it('every main edge is a bus road; no lane, footpath or motorway', () => {
    const c = cases[0];
    const g = c.p.g;
    g.edges.forEach((e, i) => {
      if (e.cls === 'main' && !g.isRemoved(i)) expect(c.roads.has(i), `main edge ${i}`).toBe(true);
    });
    for (const eid of c.roads) expect(['main', 'local']).toContain(g.edges[eid].cls);
  });

  it('no dead ends', () => {
    for (const c of cases) {
      const deg = new Map<number, number[]>();
      for (const eid of c.roads) {
        const e = c.p.g.edges[eid];
        for (const v of [e.a, e.b]) { const l = deg.get(v); if (l) l.push(eid); else deg.set(v, [eid]); }
      }
      for (const [v, es] of deg) if (es.length === 1) expect(c.p.g.edges[es[0]].cls, `${c.what} node ${v}`).toBe('main');
    }
  });
});

describe('bus lines', () => {
  it('route count', () => {
    for (const c of cases) {
      const { min, max } = c.full ? { min: 30, max: 60 } : busCount(c.k);
      expect(c.lines.length, c.what).toBeGreaterThanOrEqual(min);
      expect(c.lines.length, c.what).toBeLessThanOrEqual(max);
    }
  });

  it('mix', () => {
    for (const c of cases.filter((x) => x.full)) {
      const r = c.lines.filter((l) => l.radial).length;
      expect(r / c.lines.length, c.what).toBeGreaterThanOrEqual(0.55);
      expect(r / c.lines.length, c.what).toBeLessThanOrEqual(0.8);
      expect(r, c.what).toBeLessThanOrEqual(49);
    }
  });

  it('routes follow bus roads', () => {
    for (const c of cases) {
      for (const [i, l] of c.lines.entries()) {
        expect(l.edges.length, `${c.what} ${i}`).toBe(l.nodes.length - 1);
        expect(new Set(l.nodes).size, `${c.what} ${i} repeats a node`).toBe(l.nodes.length);
        l.edges.forEach((eid, j) => {
          const e = c.p.g.edges[eid];
          expect(c.roads.has(eid), `${c.what} ${i} edge ${eid}`).toBe(true);
          expect([e.a, e.b].sort().join(), `${c.what} ${i} edge ${eid}`).toBe([l.nodes[j], l.nodes[j + 1]].sort().join());
        });
      }
    }
  });

  it('water only on bridges', () => {
    for (const c of cases) {
      for (const l of c.lines) {
        for (const eid of l.edges) {
          const e = c.p.g.edges[eid];
          if (!e.bridge) for (const q of e.pts) expect(c.p.w.isWater(q.x, q.y), `${c.what} edge ${eid}`).toBe(false);
        }
      }
    }
  });

  it('radials end at the centre', () => {
    for (const c of cases) {
      for (const l of c.lines.filter((x) => x.radial)) {
        expect(toC(c.p, l.nodes[l.nodes.length - 1]), c.what).toBeLessThanOrEqual(800 * kk(c));
        expect(toC(c.p, l.nodes[0]), c.what).toBeGreaterThanOrEqual(1500 * kk(c));
      }
    }
  });

  it('cross-town routes skirt the centre', () => {
    for (const c of cases) {
      for (const l of c.lines.filter((x) => !x.radial)) {
        for (const v of l.nodes) expect(toC(c.p, v), `${c.what} node ${v}`).toBeGreaterThan(600 * kk(c));
      }
    }
  });

  it('no two routes mostly the same', () => {
    for (const c of cases) {
      const sets = c.lines.map((l) => new Set(l.edges));
      for (let i = 0; i < sets.length; i++) {
        for (let j = i + 1; j < sets.length; j++) {
          let shared = 0;
          for (const e of sets[i]) if (sets[j].has(e)) shared++;
          expect(shared / Math.min(sets[i].size, sets[j].size), `${c.what} ${i}/${j}`).toBeLessThan(0.8);
        }
      }
    }
  });

  it('order', () => {
    for (const c of cases) {
      const firstCross = c.lines.findIndex((l) => !l.radial);
      if (firstCross >= 0) expect(c.lines.slice(firstCross).every((l) => !l.radial), c.what).toBe(true);
      const rad = c.lines.filter((l) => l.radial).map((l) => compass(c.p, l.nodes[0]));
      const cross = c.lines.filter((l) => !l.radial).map((l) => compass(c.p, l.nodes[Math.floor(l.nodes.length / 2)]));
      for (const xs of [rad, cross]) for (let i = 1; i < xs.length; i++) expect(xs[i], c.what).toBeGreaterThanOrEqual(xs[i - 1]);
    }
  });

  it('deterministic', () => {
    const c = cases[2];
    expect(busLines(1, c.p)).toEqual(c.lines);
  });

  it('sweep: seeds 1-25 at 3000 and 4000', () => {
    for (const size of [3000, 4000]) {
      for (let seed = 1; seed <= 25; seed++) {
        const p = pipe(seed, size);
        expect(busLines(seed, p).length, `${seed}@${size}`).toBeGreaterThanOrEqual(3);
      }
    }
  }, 300_000);

  it('time', () => {
    const p = cases[0].p;
    let best = Infinity;
    for (let i = 0; i < 3; i++) { const t = performance.now(); busLines(1, p); best = Math.min(best, performance.now() - t); }
    expect(best).toBeLessThanOrEqual(700);
  }, 60_000);
});
