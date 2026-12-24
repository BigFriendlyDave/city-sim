import { stationBase } from '../../src/gen/transit/stops';
import { buildJourneyGraph, snapPoint } from '../../src/transit/planner';
import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { busCount, busLines, busRoads } from '../../src/gen/transit/bus';
import type { BusLine } from '../../src/gen/transit/bus';
import { BUS_COLOUR, BUS_HEADWAYS, CAMPUS_STOP_M, COVER_M } from '../../src/gen/transit/bus';
import { BUS_KMH, INTERCHANGE_M, buildTransit, minutesAt } from '../../src/gen/transit';
import { railRoutes } from '../../src/gen/transit/rail';
import { planTrams } from '../../src/gen/transit/tram';
import { MinHeap, walkFrom, buildWalkGraph } from '../../src/transit/walk';
import type { City, TransitRoute, TransitStop } from '../../src/model/types';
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

describe('bus routes and stops', () => {
  const cities: [string, City][] = [];
  beforeAll(() => {
    for (const [s, z] of [[1, 15000], [8, 15000], [1, 4000], [4, 6000], [5, 3000]]) cities.push([`${s}@${z}`, generateCity(s, { size: z })]);
  }, 1_200_000);
  const buses = (c: City): TransitRoute[] => c.transit!.routes.filter((r) => r.mode === 'bus');
  const busStops = (c: City): TransitStop[] => c.transit!.stops.filter((s) => s.id.startsWith('b'));
  const stop = (c: City, id: string): TransitStop => c.transit!.stops.find((s) => s.id === id)!;
  const d = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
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

  it('bus routes are numbered and timed', () => {
    for (const [what, c] of cities) {
      const rs = buses(c);
      expect(rs.length, what).toBeGreaterThanOrEqual(3);
      const nums = rs.map((r) => Number(r.id.slice(1)));
      expect(new Set(nums).size, what).toBe(nums.length);
      for (const r of rs) {
        const n = Number(r.id.slice(1));
        expect(r.id, what).toMatch(/^B\d+$/);
        expect(r.name, what).toBe(`Bus ${n}`);
        expect(r.colour, what).toBe(BUS_COLOUR);
        expect(r.loop, what).toBe(false);
        expect(BUS_HEADWAYS as readonly number[], what).toContain(r.headway);
        expect(r.minutes.length, `${what} ${r.id}`).toBe(r.stopIds.length - 1);
        const idx = stopIdx(c, r);
        r.minutes.forEach((m, j) => expect(m, `${what} ${r.id}`).toBeCloseTo(minutesAt(trackLen(r.track, idx[j], idx[j + 1]), BUS_KMH), 6));
      }
      // radials 1.. then cross-town 50..
      const radial = nums.filter((n) => n < 50), cross = nums.filter((n) => n >= 50);
      expect(radial, what).toEqual(radial.map((_, i) => i + 1));
      expect(cross, what).toEqual(cross.map((_, i) => i + 50));
    }
  });

  it('frequency follows demand', () => {
    for (const [what, c] of cities.slice(0, 2)) {
      const rs = buses(c);
      expect(new Set(rs.map((r) => r.headway)), what).toEqual(new Set(BUS_HEADWAYS));
      const seed = Number(what.split('@')[0]);
      const lines = busLines(seed, pipe(seed, 15000));
      const top = lines.reduce((b, l, i) => (l.demand > lines[b].demand ? i : b), 0);
      expect(rs[top].headway, what).toBe(10);
    }
  }, 120_000);

  it('stops lie on the track', () => {
    for (const [what, c] of cities) {
      for (const r of buses(c)) {
        const idx = stopIdx(c, r);
        expect(idx.every((i) => i >= 0), `${what} ${r.id}`).toBe(true);
        for (let j = 1; j < idx.length; j++) expect(idx[j], `${what} ${r.id}`).toBeGreaterThan(idx[j - 1]);
        expect(idx[0], `${what} ${r.id}`).toBe(0);
        expect(idx[idx.length - 1], `${what} ${r.id}`).toBe(r.track.length - 1);
      }
      for (const s of busStops(c)) {
        const q = c.roads.nodes[s.entrance];
        expect([q.x, q.y], `${what} ${s.id}`).toEqual([s.at.x, s.at.y]);
        expect(s.id, what).toMatch(/^b\d+$/);
        expect([...s.routeIds].sort(), `${what} ${s.id}`).toEqual(s.routeIds);
      }
    }
  });

  it('stop spacing', () => {
    for (const [what, c] of cities) {
      const nodeAt = new Set(c.roads.nodes.map((n) => `${n.x},${n.y}`));
      const all: number[] = []; // every gap in the city: a sparse outer route alone can sit above 400
      for (const r of buses(c)) {
        const idx = stopIdx(c, r);
        const gaps = idx.slice(1).map((b, j) => trackLen(r.track, idx[j], b));
        const longestRun = (a: number, b: number): number => {
          let best = 0, from = a;
          for (let i = a + 1; i <= b; i++) if (nodeAt.has(`${r.track[i].x},${r.track[i].y}`)) { best = Math.max(best, trackLen(r.track, from, i)); from = i; }
          return best;
        };
        gaps.forEach((g, j) => {
          expect(g, `${what} ${r.id}`).toBeGreaterThanOrEqual(200 - 1e-6); // the test sums the track in its own order: float slack
          if (g > 700) expect(longestRun(idx[j], idx[j + 1]), `${what} ${r.id} gap ${j}`).toBeGreaterThan(400);
        });
        all.push(...gaps);
      }
      const med = all.sort((a, b) => a - b)[Math.floor(all.length / 2)];
      console.log(`${what}: median bus stop gap ${Math.round(med)} m`);
      expect(med, what).toBeGreaterThanOrEqual(300);
      expect(med, what).toBeLessThanOrEqual(400);
    }
  });

  it('no two bus stops within 60 m', () => {
    for (const [what, c] of cities) {
      const bs = busStops(c);
      const cell = new Map<string, TransitStop[]>();
      for (const s of bs) { const k = `${Math.floor(s.at.x / 60)},${Math.floor(s.at.y / 60)}`; (cell.get(k) ?? cell.set(k, []).get(k)!).push(s); }
      for (const s of bs) {
        const cx = Math.floor(s.at.x / 60), cy = Math.floor(s.at.y / 60);
        for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
          for (const o of cell.get(`${x},${y}`) ?? []) if (o.id !== s.id) expect(d(s.at, o.at), `${what} ${s.id}-${o.id}`).toBeGreaterThanOrEqual(60);
        }
        for (const rid of s.routeIds) expect(c.transit!.routes.find((r) => r.id === rid)!.stopIds, `${what} ${s.id}`).toContain(s.id);
      }
    }
  });

  it('bus stop names are unique and rarely numbered', () => {
    for (const [what, c] of cities) {
      const names = busStops(c).map((s) => s.name);
      expect(new Set(names).size, what).toBe(names.length);
      expect(names.every((x) => x.length > 0), what).toBe(true);
      if (what.endsWith('@15000')) expect(names.filter((x) => /\s\d+$/.test(x)).length / names.length, what).toBeLessThanOrEqual(0.01);
    }
  });

  it('a bus stop beside a station interchanges', () => {
    const c = cities[0][1];
    const g = buildWalkGraph(c.roads);
    const others = c.transit!.stops.filter((s) => !s.id.startsWith('b'));
    const atNode = new Map<number, TransitStop[]>();
    for (const s of others) (atNode.get(s.entrance) ?? atNode.set(s.entrance, []).get(s.entrance)!).push(s);
    let named = 0;
    for (const b of busStops(c)) {
      const near = [...walkFrom(g, b.entrance, INTERCHANGE_M).keys()].flatMap((v) => atNode.get(v) ?? []);
      if (!near.length) continue;
      expect(c.transit!.interchanges.some((i) => i.a === b.id && near.some((o) => o.id === i.b)), b.id).toBe(true);
      if (near.some((o) => stationBase(o.name) === b.name)) named++;
    }
    expect(named).toBeGreaterThan(0);
  });

  it('a route ends at each university', () => {
    let seen = 0;
    for (const [what, c] of cities) {
      const g = buildWalkGraph(c.roads);
      for (const u of c.universities) {
        seen++;
        const near = walkFrom(g, u.cores[0].node, CAMPUS_STOP_M);
        const ends = buses(c).flatMap((r) => [r.stopIds[0], r.stopIds[r.stopIds.length - 1]]).map((id) => stop(c, id));
        expect(ends.some((s) => near.has(s.entrance)), `${what} ${u.id}`).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('every campus core has a bus stop within CAMPUS_STOP_M walk', () => {
    // 6@15000 (a college core no route passed), 16@4000 (a main core on a spur) and 18@4000 (a main core no
    // cross-town route reaches) need the campus routes' fallbacks; their routes must keep the bus-line rules
    const extra: [string, City][] = [];
    for (const [s, z] of [[6, 15000], [16, 4000], [18, 4000]]) {
      const what = `${s}@${z}`, p = pipe(s, z), k = z / 15000, kk = Math.max(k, 0.5);
      const ls = busLines(s, p), roads = busRoads(p.g);
      const { min, max } = busCount(k);
      expect(ls.length, what).toBeGreaterThanOrEqual(min);
      expect(ls.length, what).toBeLessThanOrEqual(max);
      const sets = ls.map((l) => new Set(l.edges));
      ls.forEach((l, i) => {
        expect(new Set(l.nodes).size, `${what} ${i}`).toBe(l.nodes.length);
        expect(l.edges.every((e) => roads.has(e)), `${what} ${i}`).toBe(true);
        if (l.radial) {
          expect(toC(p, l.nodes[0]), `${what} ${i}`).toBeGreaterThanOrEqual(1500 * kk);
          expect(toC(p, l.nodes[l.nodes.length - 1]), `${what} ${i}`).toBeLessThanOrEqual(800 * kk);
        } else for (const v of l.nodes) expect(toC(p, v), `${what} ${i}`).toBeGreaterThan(600 * kk);
        for (let j = i + 1; j < sets.length; j++) {
          let sh = 0;
          for (const e of sets[i]) if (sets[j].has(e)) sh++;
          expect(sh / Math.min(sets[i].size, sets[j].size), `${what} ${i}/${j}`).toBeLessThan(0.8);
        }
      });
      const c = generateCity(s, { size: z });
      for (const r of buses(c)) {
        const idx = stopIdx(c, r);
        idx.slice(1).forEach((b2, j) => expect(trackLen(r.track, idx[j], b2), `${what} ${r.id}`).toBeGreaterThanOrEqual(200));
      }
      const bs = busStops(c);
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(d(bs[i].at, bs[j].at), `${what} ${bs[i].id}-${bs[j].id}`).toBeGreaterThanOrEqual(60);
      extra.push([what, c]);
    }
    let cores = 0;
    for (const [what, c] of [...cities, ...extra]) {
      const g = buildWalkGraph(c.roads);
      const at = new Set(busStops(c).map((s) => s.entrance));
      for (const u of c.universities) {
        u.cores.forEach((k, i) => {
          cores++;
          expect([...walkFrom(g, k.node, CAMPUS_STOP_M).keys()].some((v) => at.has(v)), `${what} ${u.id} core ${i} ${k.name}`).toBe(true);
        });
      }
    }
    expect(cores).toBeGreaterThan(0);
  }, 600_000);

  it('stops by a campus take its name', () => {
    let checked = 0;
    for (const [what, c] of cities) {
      const g = buildWalkGraph(c.roads);
      const bs = busStops(c);
      const stationAt = new Set(c.transit!.stops.filter((s) => !s.id.startsWith('b')).map((s) => s.entrance));
      const cores = c.universities.flatMap((u) => u.cores);
      for (const s of bs) {
        const walk = walkFrom(g, s.entrance, Math.max(CAMPUS_STOP_M, INTERCHANGE_M));
        if ([...walk].some(([v, m]) => m <= INTERCHANGE_M && stationAt.has(v))) continue;
        const near = cores.filter((k) => walk.has(k.node) && walk.get(k.node)! <= CAMPUS_STOP_M)
          .sort((a, b) => walk.get(a.node)! - walk.get(b.node)! || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (!near.length) continue;
        checked++;
        if (s.name !== near[0].name) expect(bs.some((o) => o.id !== s.id && o.name === near[0].name), `${what} ${s.id} ${s.name}`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('coverage at full size', () => {
    for (const [what, c] of cities.slice(0, 2)) {
      const g = c.roads, n = g.nodes.length;
      const adj: [number, number][][] = Array.from({ length: n }, () => []);
      g.edges.forEach((e) => {
        if (e.cls === 'motorway' || e.a === e.b) return;
        let s = 0; for (let j = 1; j < e.pts.length; j++) s += d(e.pts[j - 1], e.pts[j]);
        adj[e.a].push([e.b, s]); adj[e.b].push([e.a, s]);
      });
      const dist = new Float64Array(n).fill(Infinity), h = new MinHeap();
      for (const s of busStops(c)) if (dist[s.entrance] > 0) { dist[s.entrance] = 0; h.push(0, s.entrance); }
      while (h.size) { const k = h.peekKey(); const u = h.pop(); if (k > dist[u]) continue; for (const [v, w] of adj[u]) if (k + w < dist[v] && k + w <= COVER_M) { dist[v] = k + w; h.push(k + w, v); } }
      // each home walks to the road node the journey planner snaps it to, then along the roads to a stop
      const jg = buildJourneyGraph(c);
      let tot = 0, cov = 0;
      for (const pl of c.plots) {
        if (!pl.dwellings) continue;
        let x = 0, y = 0; for (const q of pl.footprint) { x += q.x; y += q.y; } x /= pl.footprint.length; y /= pl.footprint.length;
        const snap = snapPoint(jg, { x, y });
        const best = snap ? snap.metres + dist[snap.node] : Infinity;
        tot += pl.dwellings; if (best <= COVER_M) cov += pl.dwellings;
      }
      console.log(`coverage ${what}: ${(100 * cov / tot).toFixed(1)}% of dwellings within ${COVER_M} m of a bus stop`);
      expect(cov / tot, what).toBeGreaterThanOrEqual(0.7);
    }
  }, 120_000);

  it('earlier transit unchanged', () => {
    const [, c] = cities[2];
    const p = pipe(1, 4000);
    const rail = railRoutes(p.rail, p.transfers);
    // the underground is planned by the entrances stage, and trams read the stations' road nodes from before it
    const ug = p.underground;
    const tram = planTrams(1, p, [...rail.stops, ...ug.stops].map((s) => ({ ...s, entrance: p.plannedEntrances.get(s.id)! })));
    expect(c.transit!.routes.filter((r) => r.mode !== 'bus')).toEqual([...rail.routes, ...ug.routes, ...tram.routes]);
    expect(c.transit!.stops.filter((s) => !s.id.startsWith('b'))).toEqual([...rail.stops, ...ug.stops, ...tram.stops]);
  }, 120_000);

  it('stage time', () => {
    const p = pipe(1, 15000);
    let best = Infinity;
    for (let i = 0; i < 3; i++) { const t = performance.now(); buildTransit(1, p); best = Math.min(best, performance.now() - t); }
    expect(best).toBeLessThanOrEqual(1500);
  }, 120_000);
});
