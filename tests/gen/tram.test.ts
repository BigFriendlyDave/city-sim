import { describe, it, expect, beforeAll } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { railRoutes } from '../../src/gen/transit/rail';
import { tramLines, TRAM_END_MIN, TRAM_END_MAX, TRAM_APART, TRAM_SPREAD } from '../../src/gen/transit/tram';
import type { TramLine } from '../../src/gen/transit/tram';
import { datan2 } from '../../src/core/dmath';
import type { Vec2 } from '../../src/core/geom';

interface Case { what: string; p: Pipeline; k: number; full: boolean; lines: TramLine[] }
const cases: Case[] = [];
const pipe = (seed: number, size: number): Pipeline => runPipeline(seed, { size, until: 'units' }) as Pipeline;
const mk = (seed: number, size: number): Case => {
  const p = pipe(seed, size);
  return { what: `${seed}@${size}`, p, k: size / 15000, full: size >= 15000, lines: tramLines(seed, p, railRoutes(p.rail, p.transfers).stops) };
};

beforeAll(() => {
  for (const [s, z] of [[1, 15000], [8, 15000], [1, 4000], [4, 6000], [5, 3000]]) cases.push(mk(s, z));
}, 1_200_000);

const DEG = 180 / Math.PI;
const node = (p: Pipeline, id: number): Vec2 => p.g.nodes[id];
const bearing = (p: Pipeline, q: Vec2): number => datan2(q.y - p.centre.y, q.x - p.centre.x) * DEG;
const adiff = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const ends = (c: Case): Vec2[] => c.lines.flatMap((l) => [node(c.p, l.nodes[0]), node(c.p, l.nodes[l.nodes.length - 1])]);

describe('tram lines', () => {
  it('full size has 3-4 lines; small sizes 1-2', () => {
    for (const c of cases) {
      const [lo, hi] = c.full ? [3, 4] : [1, 2];
      expect(c.lines.length, c.what).toBeGreaterThanOrEqual(lo);
      expect(c.lines.length, c.what).toBeLessThanOrEqual(hi);
    }
  });

  it('ends lie 5-6.5 km x k from the centre', () => {
    for (const c of cases) {
      const lo = (c.full ? TRAM_END_MIN : 3000) * c.k, hi = TRAM_END_MAX * c.k;
      for (const e of ends(c)) {
        const d = Math.hypot(e.x - c.p.centre.x, e.y - c.p.centre.y);
        expect(d, c.what).toBeGreaterThanOrEqual(lo - 1e-6);
        expect(d, c.what).toBeLessThanOrEqual(hi + 1e-6);
      }
    }
  });

  it("a line's ends are at least 90 deg apart", () => {
    for (const c of cases) {
      for (const l of c.lines) {
        const a = bearing(c.p, node(c.p, l.nodes[0])), b = bearing(c.p, node(c.p, l.nodes[l.nodes.length - 1]));
        expect(adiff(a, b), c.what).toBeGreaterThanOrEqual(TRAM_APART - 1e-9);
      }
    }
  });

  it('ends of different lines at least 35 deg apart (full size)', () => {
    for (const c of cases.filter((x) => x.full)) {
      const bs = ends(c).map((e) => bearing(c.p, e));
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(adiff(bs[i], bs[j]), c.what).toBeGreaterThanOrEqual(TRAM_SPREAD - 1e-9);
    }
  });

  it('lines follow main and local roads', () => {
    for (const c of cases) {
      for (const l of c.lines) {
        expect(l.edges.length, c.what).toBe(l.nodes.length - 1);
        expect(new Set(l.nodes).size, c.what).toBe(l.nodes.length);
        l.edges.forEach((eid, i) => {
          const e = c.p.g.edges[eid];
          expect(['main', 'local'], `${c.what} edge ${eid}`).toContain(e.cls);
          const [a, b] = [l.nodes[i], l.nodes[i + 1]];
          expect((e.a === a && e.b === b) || (e.a === b && e.b === a), `${c.what} edge ${eid}`).toBe(true);
        });
      }
    }
  });

  it('water only on bridges', () => {
    for (const c of cases) {
      for (const l of c.lines) {
        for (const eid of l.edges) {
          const e = c.p.g.edges[eid];
          // as the stage-1 and interchange tests do: a road that is not a bridge has no vertex in water
          if (!e.bridge) for (const q of e.pts) expect(c.p.w.isWater(q.x, q.y), `${c.what} edge ${eid}`).toBe(false);
        }
      }
    }
  });

  it('deterministic', () => {
    const c = cases[2];
    expect(tramLines(1, c.p, railRoutes(c.p.rail, c.p.transfers).stops)).toEqual(c.lines);
  });

  it('sweep: seeds 1-25 at 3000 and 4000', () => {
    for (const size of [3000, 4000]) {
      for (let seed = 1; seed <= 25; seed++) {
        const p = pipe(seed, size);
        expect(tramLines(seed, p, railRoutes(p.rail, p.transfers).stops).length, `${seed}@${size}`).toBeGreaterThanOrEqual(1);
      }
    }
  }, 300_000);
});
