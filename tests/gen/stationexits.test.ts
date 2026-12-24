import { describe, it, expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildEntrances } from '../../src/gen/entrances';
import { buildTransit } from '../../src/gen/transit';
import { assignUnits, subUnits, TARGET_RESIDENTS } from '../../src/gen/units';
import { buildBusinesses } from '../../src/gen/business';
import { STATION_PLOT_R } from '../../src/gen/transfers';
import { buildWalkGraph, walkFrom, walkPath } from '../../src/transit/walk';
import type { WalkGraph } from '../../src/transit/walk';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { quadSegDist2 } from '../../src/gen/plotgeom';
import { hashNumbers, fnv1a32 } from '../../src/core/hash';
import type { TransitNetwork } from '../../src/model/types';

const SMALL = [1, 2, 4].map((seed) => [seed, 4000] as const);
const FULL = [1, 2, 4, 1211232].map((seed) => [seed, 15000] as const);
const ALL = [...SMALL, ...FULL];

type Exit = Required<Pipeline>['stationExits'][number];
interface Built {
  /** The pipeline with the second exits. */
  p: Required<Pipeline>;
  /** The same city through the entrances, without them. */
  q: Required<Pipeline>;
  walk: WalkGraph;
  before: WalkGraph;
  /** Surface stations cut off on the city without second exits: rail node -> the station's road node. */
  cut: Map<number, number>;
}

/** The city through the entrances stage without the second exits. */
function unexited(seed: number, size: number): Required<Pipeline> {
  const q = runPipeline(seed, { size, until: 'transfers' }) as Required<Pipeline>;
  q.underground = buildEntrances(seed, q);
  return q;
}

const cache = new Map<string, Built>();
function build(seed: number, size: number): Built {
  const key = `${seed}@${size}`;
  let b = cache.get(key);
  if (b) return b;
  const p = runPipeline(seed, { size, until: 'entrances' }) as Required<Pipeline>;
  const q = unexited(seed, size);
  const before = buildWalkGraph(q.g);
  b = { p, q, before, walk: buildWalkGraph(p.g), cut: cutOff(q, before) };
  cache.set(key, b);
  return b;
}

const isStreetNode = (p: Required<Pipeline>, n: number): boolean => {
  const cls = p.g.edgesAt(n).map((id) => p.g.edges[id].cls);
  return !cls.includes('motorway') && cls.some((c) => c === 'main' || c === 'local' || c === 'lane');
};

/** Surface stations with a street node within 300 m straight but over 600 m on foot. */
function cutOff(p: Required<Pipeline>, wg: WalkGraph): Map<number, number> {
  const centre = walkFrom(wg, p.g.nearestNode(p.centre, p.size), Infinity);
  const out = new Map<number, number>();
  for (const t of p.transfers) {
    if (t.kind !== 'station_entrance' || p.rail.nodes[t.railNode!].station!.underground) continue;
    const near = walkFrom(wg, t.roadNode, 600);
    if (p.g.nodesNear(p.g.nodes[t.roadNode], 300).some((n) => centre.has(n) && !near.has(n) && isStreetNode(p, n))) out.set(t.railNode!, t.roadNode);
  }
  return out;
}

const roadNodeOf = (p: Required<Pipeline>, railNode: number): number =>
  p.transfers.find((t) => t.kind === 'station_entrance' && t.railNode === railNode)!.roadNode;

/** The exit's edges chained from the station into one line; fails if they do not chain. */
function lineOf(p: Required<Pipeline>, x: Exit): Vec2[] {
  let at = roadNodeOf(p, x.railNode);
  const left = new Set(x.edgeIds);
  const line: Vec2[] = [{ x: p.g.nodes[at].x, y: p.g.nodes[at].y }];
  while (left.size) {
    const id = [...left].find((e) => p.g.edges[e].a === at || p.g.edges[e].b === at);
    expect(id, `exit of ${x.railNode} is broken at node ${at}`).toBeDefined();
    left.delete(id!);
    const e = p.g.edges[id!];
    expect(e.cls).toBe('footpath');
    expect(e.bridge).toBe(false);
    line.push(...(e.a === at ? e.pts : e.pts.slice().reverse()).slice(1));
    at = e.a === at ? e.b : e.a;
  }
  expect(at, `exit of ${x.railNode} ends elsewhere`).toBe(x.to);
  return line;
}

/** Every rule the exit's line breaks. */
function violations(p: Required<Pipeline>, x: Exit, line: Vec2[]): string[] {
  const bad: string[] = [];
  const v = p.g.nodes[roadNodeOf(p, x.railNode)];
  const half = 1.5;
  const near = p.plots.filter((pl) => pl.type !== 'gap_site' && dist(pl.footprint[0], v) < 700
    && !(pl.type === 'station' && pl.footprint.some((c) => dist(c, v) <= STATION_PLOT_R)));
  const lim = (half + 1.4 - 1e-6) ** 2;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    for (const pl of near) {
      if (pointInPolygon(a, pl.footprint) || quadSegDist2(pl.footprint, a.x, a.y, b.x, b.y) < lim) bad.push(`${x.railNode}: building ${pl.id}`);
    }
    if (p.w.segmentWet(a, b)) bad.push(`${x.railNode}: water`);
    for (const e of p.g.edges) {
      if (p.g.isRemoved(e.id) || !(e.cls === 'motorway' || e.bridge)) continue;
      for (let k = 1; k < e.pts.length; k++) if (segIntersect(a, b, e.pts[k - 1], e.pts[k])) bad.push(`${x.railNode}: ${e.cls} ${e.bridge ? 'bridge ' : ''}${e.id}`);
    }
    for (const e of p.rail.edges) {
      if (e.tunnel) continue;
      for (let k = 1; k < e.pts.length; k++) {
        const h = segIntersect(a, b, e.pts[k - 1], e.pts[k]);
        if (h && dist(h.pt, v) > 24) bad.push(`${x.railNode}: track ${dist(h.pt, v).toFixed(0)} m away`);
      }
    }
  }
  return bad;
}

const digest = (s: unknown): number => fnv1a32(JSON.stringify(s));
const plotDigest = (p: Required<Pipeline>): number => hashNumbers(p.plots.map((pl) => digest(pl)));
const stopsOf = (t: TransitNetwork, mode: string): [string, number, number][] => {
  const ids = new Set(t.routes.filter((r) => r.mode === mode).flatMap((r) => r.stopIds));
  return t.stops.filter((s) => ids.has(s.id)).map((s) => [s.name, s.at.x, s.at.y]);
};

describe('second station exits', () => {
  it('each leads from its station to a street node that was far on foot, at most one each', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const exits = b.p.stationExits;
      expect(new Set(exits.map((x) => x.railNode)).size, `${seed}@${size}`).toBe(exits.length);
      for (const x of exits) {
        const from = roadNodeOf(b.p, x.railNode);
        expect(b.p.rail.nodes[x.railNode].station!.underground).toBe(false);
        expect(isStreetNode(b.q, x.to), `${seed}@${size} ${x.railNode}`).toBe(true);
        expect(dist(b.p.g.nodes[x.to], b.p.g.nodes[from])).toBeLessThanOrEqual(300);
        expect(polylineLength(lineOf(b.p, x))).toBeLessThanOrEqual(450);
        expect(walkFrom(b.before, from, 600).has(x.to), `${seed}@${size} ${x.railNode} was already near`).toBe(false);
      }
    }
  }, 600_000);

  it('keeps clear of buildings, water, motorways, road bridges and track beyond the station', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      expect(b.p.stationExits.flatMap((x) => violations(b.p, x, lineOf(b.p, x))).slice(0, 8), `${seed}@${size}`).toEqual([]);
    }
  }, 600_000);

  it('no two run along each other', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const lines = b.p.stationExits.map((x) => lineOf(b.p, x));
      for (let i = 0; i < lines.length; i++) {
        for (let j = 0; j < i; j++) {
          if (dist(lines[i][0], lines[j][0]) > 900) continue;
          let along = 0;
          for (let s = 0; s < polylineLength(lines[i]); s += 1) {
            if (projectToPolyline(lines[j], pointAtChainage(lines[i], s).pt).dist < 2) along++;
          }
          expect(along, `${seed}@${size} exits ${i} and ${j}`).toBeLessThan(12);
        }
      }
    }
  }, 600_000);

  it('moves no plot, rail or transit stop', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const k = `${seed}@${size}`;
      expect(plotDigest(b.p), k).toBe(plotDigest(b.q));
      expect(digest(b.p.rail.nodes), k).toBe(digest(b.q.rail.nodes));
      expect(digest(b.p.rail.edges), k).toBe(digest(b.q.rail.edges));
      expect(b.p.underground, k).toEqual(b.q.underground);
      expect(b.p.transfers, k).toEqual(b.q.transfers);
      // the transit stage wants the homes and workplaces too, so both cities are run on to it
      const k2 = (size / 15000) ** 2;
      const [after, base] = [runPipeline(seed, { size, until: 'businesses' }) as Required<Pipeline>, unexited(seed, size)].map((c, i) => {
        if (i) {
          assignUnits(seed, c.plots, TARGET_RESIDENTS, k2);
          for (const pl of c.plots) { const u = subUnits(pl); if (u.length) pl.address.subUnits = u; }
          c.businesses = buildBusinesses(seed, c.plots, c.streets, c.shopping, c.cityName);
        }
        return buildTransit(seed, c);
      });
      expect(stopsOf(after, 'tram'), `${k} tram stops`).toEqual(stopsOf(base, 'tram'));
      expect(stopsOf(after, 'underground'), `${k} subway stops`).toEqual(stopsOf(base, 'underground'));
      const bus = stopsOf(base, 'bus').map((s) => s.join()), now = stopsOf(after, 'bus').map((s) => s.join());
      expect(digest(now), `${k} bus stops (${bus.length} -> ${now.length})`).toBe(digest(bus));
    }
  }, 600_000);

  it('leaves every street with edges that form its line', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const g = b.p.g, bad: string[] = [], listed = new Set<number>();
      for (const e of g.edges) {
        if (g.isRemoved(e.id)) continue;
        for (const n of [e.a, e.b]) if (g.isNodeRemoved(n)) bad.push(`edge ${e.id} on a removed node`);
      }
      for (const s of b.p.streets) {
        let total = 0, last = -Infinity;
        for (const id of s.edgeIds) {
          const e = g.edges[id];
          listed.add(id);
          if (g.isRemoved(id) || e.streetId !== s.id) bad.push(`${s.name}: edge ${id}`);
          const len = polylineLength(e.pts);
          total += len;
          const at = projectToPolyline(s.line, pointAtChainage(e.pts, len / 2).pt);
          if (at.dist > 2) bad.push(`${s.name}: edge ${id} ${at.dist.toFixed(1)} m off its line`);
          if (at.s < last) bad.push(`${s.name}: edge ${id} out of order`);
          last = at.s;
        }
        if (Math.abs(total - s.length) > 3 + s.length * 0.005) bad.push(`${s.name}: edges ${total.toFixed(0)} m of ${s.length.toFixed(0)}`);
      }
      for (const e of g.edges) if (!g.isRemoved(e.id) && e.cls !== 'footpath' && !listed.has(e.id)) bad.push(`edge ${e.id} in no street`);
      expect(bad.slice(0, 8), `${seed}@${size}`).toEqual([]);
    }
  }, 600_000);

  it('serves at least 90% of cut-off stations', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const has = new Set(b.p.stationExits.map((x) => x.railNode));
      const still = cutOff(b.p, b.walk);
      const served = [...b.cut.keys()].filter((r) => has.has(r) || !still.has(r)).length;
      const lens = b.p.stationExits.map((x) => polylineLength(lineOf(b.p, x))).sort((a, c) => a - c);
      console.log(`${seed}@${size}: cut off ${b.cut.size}, routed ${has.size}, served by a neighbour ${served - has.size}; path median ${lens[lens.length >> 1]?.toFixed(0)} longest ${lens[lens.length - 1]?.toFixed(0)}`);
      if (size === 15000) expect(served / b.cut.size, `${seed}@${size}`).toBeGreaterThanOrEqual(0.9);
    }
  }, 600_000);

  it('brings the three named subway stations within reach', () => {
    for (const [seed, size, station, stop, max] of [
      [1211232, 15000, 'Culfield', 'Culfield West', 300],
      [2, 15000, 'Kirk', 'Kirk West', 300],
      [1, 15000, 'Drumlaw', 'Drumlaw', 500],
    ] as const) {
      const b = build(seed, size);
      const rail = b.p.rail.nodes.find((n) => n.station?.name === `${station} Station` && !n.station.underground)!;
      const from = roadNodeOf(b.p, rail.id);
      const to = b.p.underground.stops.find((s) => s.name === stop)!.entrance;
      const was = walkPath(b.before, from, to, 1e6)?.metres, now = walkPath(b.walk, from, to, 1e6)!.metres;
      console.log(`${station} station to ${stop}: ${was?.toFixed(0)} -> ${now.toFixed(0)} m`);
      expect(now).toBeLessThan(max);
    }
  }, 600_000);

  it('never stops a small city generating', () => {
    for (const size of [2000, 3000]) {
      for (let seed = 1; seed <= 40; seed++) {
        try {
          runPipeline(seed, { size, until: 'entrances' });
        } catch (e) {
          expect((e as Error).message, `${seed}@${size}`).toMatch(/rail station \d+ has no entrance/);
        }
      }
    }
  }, 600_000);
});
