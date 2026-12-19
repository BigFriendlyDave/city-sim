import { stationBase } from '../../src/gen/transit/stops';
import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { railRoutes } from '../../src/gen/transit/rail';
import { CAMPUS_STOP_M } from '../../src/gen/transit/bus';
import { tramLines, TRAM_CENTRE_R, TRAM_END_RUN, TRAM_END_CLOSE, TRAM_MIN_K, TRAM_END_MIN, TRAM_END_MAX, TRAM_APART, TRAM_SPREAD, TRAM_COLOURS, STOP_SHARE, STOP_MAX } from '../../src/gen/transit/tram';
import { INTERCHANGE_M, TRAM_KMH, minutesAt } from '../../src/gen/transit';
import { buildWalkGraph, walkFrom } from '../../src/transit/walk';
import type { City, TransitRoute, TransitStop } from '../../src/model/types';
import type { TramLine } from '../../src/gen/transit/tram';
import { datan2 } from '../../src/core/dmath';
import { fnv1a32 } from '../../src/core/hash';
import type { Vec2 } from '../../src/core/geom';

interface Case { what: string; p: Pipeline; k: number; full: boolean; lines: TramLine[] }
const cases: Case[] = [];
const pipe = (seed: number, size: number): Pipeline => runPipeline(seed, { size, until: 'units' }) as Pipeline;
const mk = (seed: number, size: number): Case => {
  const p = pipe(seed, size);
  return { what: `${seed}@${size}`, p, k: size / 15000, full: size >= 15000, lines: tramLines(seed, p, railRoutes(p.rail, p.transfers).stops) };
};

beforeAll(() => {
  for (const [s, z] of [[1, 15000], [8, 15000], [1, 4000], [4, 6000], [5, 3000], [21, 3000]]) cases.push(mk(s, z));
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

  it('ends head inward: each end closes TRAM_END_CLOSE on the centre within its first TRAM_END_RUN (m x kk)', () => {
    for (const c of cases) {
      const len = (eid: number) => { const pts = c.p.g.edges[eid].pts; let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return s; };
      const toC = (id: number) => Math.hypot(node(c.p, id).x - c.p.centre.x, node(c.p, id).y - c.p.centre.y);
      for (const [li, l] of c.lines.entries()) {
        for (const [nodes, edges] of [[l.nodes, l.edges], [[...l.nodes].reverse(), [...l.edges].reverse()]]) {
          let m = 0, i = 0;
          const kk = Math.max(c.k, TRAM_MIN_K);
          while (i < edges.length && m + len(edges[i]) <= TRAM_END_RUN * kk) m += len(edges[i++]);
          expect(toC(nodes[0]) - toC(nodes[i]), `${c.what} line ${li} end ${nodes[0]}`).toBeGreaterThanOrEqual(TRAM_END_CLOSE * kk);
        }
      }
    }
  });

  it('every line passes within TRAM_CENTRE_R x kk of the centre', () => {
    for (const c of cases) {
      for (const [li, l] of c.lines.entries()) {
        const near = Math.min(...l.nodes.map((id) => Math.hypot(node(c.p, id).x - c.p.centre.x, node(c.p, id).y - c.p.centre.y)));
        expect(near, `${c.what} line ${li}`).toBeLessThanOrEqual(TRAM_CENTRE_R * Math.max(c.k, TRAM_MIN_K));
      }
    }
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

describe('tram routes and stops', () => {
  const cities: [string, City][] = [];
  beforeAll(() => {
    for (const [s, z] of [[1, 15000], [8, 15000], [1, 4000], [4, 6000], [5, 3000]]) cities.push([`${s}@${z}`, generateCity(s, { size: z })]);
  }, 1_200_000);
  const trams = (c: City): TransitRoute[] => c.transit!.routes.filter((r) => r.mode === 'tram');
  const tramStops = (c: City): TransitStop[] => c.transit!.stops.filter((s) => s.id.startsWith('t'));
  const stop = (c: City, id: string): TransitStop => c.transit!.stops.find((s) => s.id === id)!;
  const d = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
  /** Track vertex index of each stop of a route, in order. */
  const stopIdx = (c: City, r: TransitRoute): number[] => {
    let from = 0;
    return r.stopIds.map((id) => {
      const at = stop(c, id).at;
      const i = r.track.findIndex((q, j) => j >= from && q.x === at.x && q.y === at.y);
      from = Math.max(i, 0);
      return i;
    });
  };
  const trackLen = (pts: Vec2[], a: number, b: number): number => { let s = 0; for (let i = a + 1; i <= b; i++) s += d(pts[i - 1], pts[i]); return s; };

  it('trams unchanged by the move', () => {
    const snap = (c: City): number => {
      const routes = c.transit!.routes.filter((r) => r.mode === 'tram');
      const stops = c.transit!.stops.filter((s) => s.id.startsWith('t'));
      return fnv1a32(JSON.stringify({ routes, stops }));
    };
    const got = { '1@4000': snap(cities.find(([w]) => w === '1@4000')![1]), '8@15000': snap(cities.find(([w]) => w === '8@15000')![1]) };
    // re-recorded when stops beside a station dropped " Station" (names only), and again when universities became
    // street-naming landmarks (stop names only: the routes and stop positions hash the same with names blanked)
    expect(got).toEqual({ '1@4000': 613900508, '8@15000': 1703144877 });
  });

  it('tram routes are numbered and timed', () => {
    for (const [what, c] of cities) {
      const rs = trams(c);
      expect(rs.length, what).toBeGreaterThanOrEqual(1);
      rs.forEach((r, i) => {
        expect(r.id, what).toBe(`T${i + 1}`);
        expect(r.name, what).toBe(`Tram ${i + 1}`);
        expect(r.headway, what).toBe(8);
        expect(r.loop, what).toBe(false);
        expect(TRAM_COLOURS, what).toContain(r.colour);
        expect(r.minutes.length, what).toBe(r.stopIds.length - 1);
        const idx = stopIdx(c, r);
        r.minutes.forEach((m, j) => expect(Math.abs(m - minutesAt(trackLen(r.track, idx[j], idx[j + 1]), TRAM_KMH)), `${what} ${r.id} ${j}`).toBeLessThan(1e-6));
      });
      expect(new Set(rs.map((r) => r.colour)).size, what).toBe(rs.length);
    }
  });

  it('stops lie on the track', () => {
    for (const [what, c] of cities) {
      for (const r of trams(c)) {
        const idx = stopIdx(c, r);
        expect(idx.every((i) => i >= 0), `${what} ${r.id}`).toBe(true);
        for (let j = 1; j < idx.length; j++) expect(idx[j], `${what} ${r.id}`).toBeGreaterThan(idx[j - 1]);
        expect(idx[0], what).toBe(0);
        expect(idx[idx.length - 1], what).toBe(r.track.length - 1);
      }
      for (const s of tramStops(c)) {
        const n = c.roads.nodes.find((x) => x.id === s.entrance)!;
        expect({ x: n.x, y: n.y }, `${what} ${s.id}`).toEqual(s.at);
        expect([...s.routeIds].sort(), what).toEqual(s.routeIds);
      }
    }
  });

  it('stop spacing', () => {
    for (const [what, c] of cities) {
      for (const r of trams(c)) {
        const idx = stopIdx(c, r);
        const gaps = idx.slice(1).map((b, j) => trackLen(r.track, idx[j], b));
        // a gap over 900 m only where the road runs more than STOP_MAX with no node to stop at
        const nodeAt = new Set(c.roads.nodes.map((n) => `${n.x},${n.y}`));
        const longestRun = (a: number, b: number): number => {
          let best = 0, from = a;
          for (let i = a + 1; i <= b; i++) if (nodeAt.has(`${r.track[i].x},${r.track[i].y}`)) { best = Math.max(best, trackLen(r.track, from, i)); from = i; }
          return best;
        };
        gaps.forEach((g, j) => {
          expect(g, `${what} ${r.id}`).toBeGreaterThanOrEqual(250);
          if (g > 900) expect(longestRun(idx[j], idx[j + 1]), `${what} ${r.id} gap ${j}`).toBeGreaterThan(STOP_MAX);
        });
        const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
        expect(med, `${what} ${r.id}`).toBeGreaterThanOrEqual(400);
        expect(med, `${what} ${r.id}`).toBeLessThanOrEqual(600);
      }
    }
  });

  it('no two tram stops within 60 m', () => {
    for (const [what, c] of cities) {
      const ts = tramStops(c);
      for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) expect(d(ts[i].at, ts[j].at), `${what} ${ts[i].id}-${ts[j].id}`).toBeGreaterThanOrEqual(STOP_SHARE);
      for (const s of ts) for (const rid of s.routeIds) expect(c.transit!.routes.find((r) => r.id === rid)!.stopIds, `${what} ${s.id}`).toContain(s.id);
    }
  });

  it('names are unique among tram stops', () => {
    for (const [what, c] of cities) {
      const names = tramStops(c).map((s) => s.name);
      expect(new Set(names).size, what).toBe(names.length);
      expect(names.every((x) => x.length > 0), what).toBe(true);
    }
  });

  it('a route end near a station interchanges with a station', () => {
    for (const [what, c] of cities.slice(0, 2)) {
      const k = c.size / 15000;
      const stations = c.transit!.stops.filter((s) => !/^[tb]/.test(s.id));
      for (const r of trams(c)) {
        for (const id of [r.stopIds[0], r.stopIds[r.stopIds.length - 1]]) {
          const e = stop(c, id);
          if (!stations.some((s) => d(s.at, e.at) <= 300 * k)) continue;
          expect(c.transit!.interchanges.some((i) => (i.a === id && !/^[tb]/.test(i.b)) || (i.b === id && !/^[tb]/.test(i.a))), `${what} ${r.id} ${e.name}`).toBe(true);
        }
      }
    }
  });

  it('a stop beside a station takes its name (one stop per name) and interchanges', () => {
    const c = cities[0][1];
    const g = buildWalkGraph(c.roads);
    const stations = c.transit!.stops.filter((s) => !/^[tb]/.test(s.id));
    const byEntrance = new Map<number, TransitStop[]>();
    for (const s of stations) { const l = byEntrance.get(s.entrance); if (l) l.push(s); else byEntrance.set(s.entrance, [s]); }
    let found = 0;
    for (const t of tramStops(c)) {
      let best: TransitStop | null = null, bm = Infinity;
      for (const [node, m] of walkFrom(g, t.entrance, INTERCHANGE_M)) {
        for (const s of byEntrance.get(node) ?? []) if (m < bm || (m === bm && best && s.id < best.id)) { bm = m; best = s; }
      }
      if (!best) continue;
      found++;
      // the station's base name (no " Station"), unless another tram stop by the same station already has it
      const base = stationBase(best.name);
      expect(t.name.endsWith(' Station'), t.id).toBe(false);
      if (t.name !== base) {
        expect(tramStops(c).some((o) => o.name === base), t.id).toBe(true);
        expect(t.name.startsWith(base), t.id).toBe(false);
      }
      const [a, b] = t.id < best.id ? [t.id, best.id] : [best.id, t.id];
      expect(c.transit!.interchanges.some((i) => i.a === a && i.b === b), `${t.id}-${best.id}`).toBe(true);
    }
    expect(found).toBeGreaterThan(0);
  });
  it('stops by a campus take its name', () => {
    for (const [what, c] of cities) {
      const g = buildWalkGraph(c.roads);
      const ts = tramStops(c);
      const stationAt = new Set(c.transit!.stops.filter((s) => !/^[tb]/.test(s.id)).map((s) => s.entrance));
      const cores = c.universities.flatMap((u) => u.cores);
      for (const s of ts) {
        const walk = walkFrom(g, s.entrance, Math.max(CAMPUS_STOP_M, INTERCHANGE_M));
        if ([...walk].some(([v, m]) => m <= INTERCHANGE_M && stationAt.has(v))) continue;
        const near = cores.filter((k) => walk.has(k.node) && walk.get(k.node)! <= CAMPUS_STOP_M)
          .sort((a, b) => walk.get(a.node)! - walk.get(b.node)! || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (!near.length) continue;
        if (s.name !== near[0].name) expect(ts.some((o) => o.id !== s.id && o.name === near[0].name), `${what} ${s.id} ${s.name}`).toBe(true);
      }
      console.log(`${what}: tram stops named after a campus core: ${ts.filter((s) => cores.some((k) => k.name === s.name)).map((s) => s.name).join(', ') || 'none'}`);
    }
  });
});
