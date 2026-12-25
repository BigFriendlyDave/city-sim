import { describe, it, expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildEntrances } from '../../src/gen/entrances';
import { RoadGraph } from '../../src/gen/roadgraph';
import { acrossLine, Field, lay } from '../../src/gen/stationexits';
import { SpatialGrid } from '../../src/core/spatial';
import { buildTransit } from '../../src/gen/transit';
import { assignUnits, subUnits, TARGET_RESIDENTS } from '../../src/gen/units';
import { buildBusinesses } from '../../src/gen/business';
import { buildWalkGraph, walkFrom, walkPath } from '../../src/transit/walk';
import type { WalkGraph } from '../../src/transit/walk';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { polyBox, quadSegDist2 } from '../../src/gen/plotgeom';
import { hashNumbers, fnv1a32 } from '../../src/core/hash';
import type { GEdge, Plot, TransitNetwork } from '../../src/model/types';

const SMALL = [1, 2, 4].map((seed) => [seed, 4000] as const);
const FULL = [1, 2, 4, 1211232].map((seed) => [seed, 15000] as const);
const ALL = [...SMALL, [6, 6000] as const, ...FULL];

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

/**
 * Two cities from one run: `p` as the pipeline makes it, and `q`, its own copy of everything the later stages change,
 * taken as the entrances stage starts and run through it without the second exits. Both end where
 * `runPipeline(until: 'businesses')` leaves a city (the transit stage wants the homes and workplaces).
 */
function pair(seed: number, size: number): { p: Required<Pipeline>; q: Required<Pipeline> } {
  let q!: Required<Pipeline>;
  const p = runPipeline(seed, {
    size, until: 'businesses',
    before: (stage, x) => {
      if (stage !== 'entrances') return;
      const c = x as Required<Pipeline>;
      q = {
        ...c, g: c.g.clone(), plots: structuredClone(c.plots), streets: structuredClone(c.streets), transfers: structuredClone(c.transfers),
        rail: { ...c.rail, nodes: structuredClone(c.rail.nodes), edges: structuredClone(c.rail.edges) },
      };
    },
  }) as Required<Pipeline>;
  q.underground = buildEntrances(seed, q);
  q.transitRoads = q.g;
  assignUnits(seed, q.plots, TARGET_RESIDENTS, (size / 15000) ** 2);
  for (const pl of q.plots) { const u = subUnits(pl); if (u.length) pl.address.subUnits = u; }
  q.businesses = buildBusinesses(seed, q.plots, q.streets, q.shopping, q.cityName);
  return { p, q };
}

const cache = new Map<string, Built>();
function build(seed: number, size: number): Built {
  const key = `${seed}@${size}`;
  let b = cache.get(key);
  if (b) return b;
  // one pair of cities for every test: nothing below changes them
  const { p, q } = pair(seed, size);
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

/** The footpath's full width. */
const HALF = 1.5;

/** Every rule the exit's new edges break, over the path's full width. */
function violations(p: Required<Pipeline>, x: Exit): string[] {
  const bad: string[] = [];
  const v = p.g.nodes[roadNodeOf(p, x.railNode)];
  const near = p.plots.filter((pl) => pl.type !== 'gap_site' && dist(pl.footprint[0], v) < 700);
  const lim = (HALF + 1.4 - 1e-6) ** 2;
  for (const id of x.edgeIds) {
    const line = p.g.edges[id].pts;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      for (const pl of near) {
        if (pointInPolygon(a, pl.footprint) || quadSegDist2(pl.footprint, a.x, a.y, b.x, b.y) < lim) bad.push(`${x.railNode}: building ${pl.id}`);
      }
      const len = dist(a, b) || 1;
      const nx = (-(b.y - a.y) / len) * HALF, ny = ((b.x - a.x) / len) * HALF;
      for (const k of [-1, 0, 1]) {
        if (p.w.segmentWet({ x: a.x + k * nx, y: a.y + k * ny }, { x: b.x + k * nx, y: b.y + k * ny })) bad.push(`${x.railNode}: water`);
      }
      const steps = Math.ceil(len);
      for (let s = 0; s <= steps; s++) {
        const q = { x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps };
        const box = { minX: q.x - 40, minY: q.y - 40, maxX: q.x + 40, maxY: q.y + 40 };
        for (const o of p.g.edgesIn(box).map((n) => p.g.edges[n])) {
          if ((o.cls === 'motorway' || o.bridge) && projectToPolyline(o.pts, q).dist < HALF + o.width / 2) bad.push(`${x.railNode}: ${o.cls} ${o.bridge ? 'bridge ' : ''}${o.id}`);
        }
        if (dist(q, v) <= 24) continue;
        for (const e of p.rail.edges) {
          if (!e.tunnel && projectToPolyline(e.pts, q).dist < HALF) bad.push(`${x.railNode}: track ${dist(q, v).toFixed(0)} m away`);
        }
      }
    }
  }
  return [...new Set(bad)];
}

/**
 * How far (m, sampled each metre) the new edge runs beside the other: within the sum of their half widths of its centre
 * line, leaving out what a junction needs. A path joining or crossing another at 30 degrees or steeper is that close for
 * no more than twice the sum from the shared node, so that much is allowed at each end of the new edge.
 */
function beside(n: GEdge, o: GEdge): number {
  const h = n.width / 2 + o.width / 2;
  const a = n.pts[0], b = n.pts[n.pts.length - 1];
  let out = 0;
  const len = polylineLength(n.pts);
  for (let s = 0.5; s < len; s++) {
    const q = pointAtChainage(n.pts, s).pt;
    if (dist(q, a) > 2 * h && dist(q, b) > 2 * h && projectToPolyline(o.pts, q).dist < h - 0.05) out++;
  }
  return out;
}

const boxOf = (pts: Vec2[], by: number) => {
  const b = polyBox(pts);
  return { minX: b.minX - by, minY: b.minY - by, maxX: b.maxX + by, maxY: b.maxY + by };
};

const digest = (s: unknown): number => fnv1a32(JSON.stringify(s));
const plotDigest = (p: Required<Pipeline>): number => hashNumbers(p.plots.map((pl) => digest(pl)));
const stopsOf = (t: TransitNetwork, mode: string): [string, number, number][] => {
  const ids = new Set(t.routes.filter((r) => r.mode === mode).flatMap((r) => r.stopIds));
  return t.stops.filter((s) => ids.has(s.id)).map((s) => [s.name, s.at.x, s.at.y]);
};

describe('second station exits', () => {
  it('gives at most one way out each: new footpaths, to a street node that was far on foot and now is near', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const exits = b.p.stationExits;
      expect(new Set(exits.map((x) => x.railNode)).size, `${seed}@${size}`).toBe(exits.length);
      for (const x of exits) {
        const from = roadNodeOf(b.p, x.railNode), k = `${seed}@${size} ${x.railNode}`;
        expect(b.p.rail.nodes[x.railNode].station!.underground).toBe(false);
        expect(isStreetNode(b.q, x.to), k).toBe(true);
        expect(dist(b.p.g.nodes[x.to], b.p.g.nodes[from])).toBeLessThanOrEqual(300);
        expect(x.edgeIds.length, k).toBeGreaterThan(0);
        for (const id of x.edgeIds) {
          const e = b.p.g.edges[id];
          expect([e.cls, e.bridge, id >= b.q.g.edges.length], `${k} edge ${id}`).toEqual(['footpath', false, true]);
        }
        // the whole way out, whatever it walks along of the streets and paths already there
        expect(walkPath(b.walk, from, x.to, 1e6)!.metres, k).toBeLessThanOrEqual(450);
        expect(walkFrom(b.before, from, 600).has(x.to), `${k} was already near`).toBe(false);
      }
    }
  }, 600_000);

  it('keeps clear of buildings, water, motorways, road bridges and track beyond the station', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      expect(b.p.stationExits.flatMap((x) => violations(b.p, x)).slice(0, 8), `${seed}@${size}`).toEqual([]);
    }
  }, 600_000);

  it('runs no new footpath beside a street or path, old or another exit', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const bad: string[] = [];
      const laid = new Map<number, number>();
      for (const x of b.p.stationExits) for (const id of x.edgeIds) laid.set(id, x.railNode);
      for (const [id, rail] of laid) {
        const n = b.p.g.edges[id];
        const box = boxOf(n.pts, 20);
        const others = [...b.q.g.edgesIn(box).map((i) => b.q.g.edges[i]), ...[...laid.keys()].filter((i) => i !== id).map((i) => b.p.g.edges[i])];
        for (const o of others) {
          const m = beside(n, o);
          if (m > 1) bad.push(`station ${rail}: ${m} of ${polylineLength(n.pts).toFixed(0)} m beside ${o.cls} ${o.streetId ?? o.id}`);
        }
      }
      expect(bad, `${seed}@${size}`).toEqual([]);
    }
  }, 600_000);

  it('moves no plot, rail or transit stop, and changes of train use the new paths', () => {
    let gained = 0;
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const k = `${seed}@${size}`;
      expect(plotDigest(b.p), k).toBe(plotDigest(b.q));
      expect(digest(b.p.rail.nodes), k).toBe(digest(b.q.rail.nodes));
      expect(digest(b.p.rail.edges), k).toBe(digest(b.q.rail.edges));
      expect(b.p.underground, k).toEqual(b.q.underground);
      expect(b.p.transfers, k).toEqual(b.q.transfers);
      const after = buildTransit(seed, b.p), base = buildTransit(seed, b.q);
      expect(stopsOf(after, 'tram'), `${k} tram stops`).toEqual(stopsOf(base, 'tram'));
      expect(stopsOf(after, 'underground'), `${k} subway stops`).toEqual(stopsOf(base, 'underground'));
      const bus = stopsOf(base, 'bus').map((s) => s.join()), now = stopsOf(after, 'bus').map((s) => s.join());
      expect(digest(now), `${k} bus stops (${bus.length} -> ${now.length})`).toBe(digest(bus));
      const node = new Map(after.stops.map((s) => [s.id, s.entrance]));
      for (const i of after.interchanges) {
        const d = walkFrom(b.walk, node.get(i.a)!, i.metres + 1).get(node.get(i.b)!);
        expect(Math.abs((d ?? Infinity) - i.metres), `${k} ${i.a}-${i.b}`).toBeLessThan(0.51);
      }
      const was = new Map(base.interchanges.map((i) => [`${i.a} ${i.b}`, i.metres]));
      gained += after.interchanges.filter((i) => i.metres < (was.get(`${i.a} ${i.b}`) ?? Infinity)).length;
    }
    // some are made or shortened by a second exit: planned on the roads from before them, none would be
    expect(gained).toBeGreaterThan(0);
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

  it('gives at least 90% of cut-off stations a way out of their own', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const has = new Set(b.p.stationExits.map((x) => x.railNode));
      const own = [...b.cut.keys()].filter((r) => has.has(r)).length;
      const still = cutOff(b.p, b.walk);
      const neighbour = [...b.cut.keys()].filter((r) => !has.has(r) && !still.has(r)).length;
      const lens = b.p.stationExits.map((x) => walkPath(b.walk, roadNodeOf(b.p, x.railNode), x.to, 1e6)!.metres).sort((a, c) => a - c);
      const laid = b.p.stationExits.map((x) => x.edgeIds.reduce((s, id) => s + polylineLength(b.p.g.edges[id].pts), 0)).sort((a, c) => a - c);
      console.log(`${seed}@${size}: cut off ${b.cut.size}, own exit ${own}, relieved by a neighbour ${neighbour}; way out median ${lens[lens.length >> 1]?.toFixed(0)} longest ${lens[lens.length - 1]?.toFixed(0)}; new path median ${laid[laid.length >> 1]?.toFixed(0)}`);
      if (size === 15000) expect(own / b.cut.size, `${seed}@${size}`).toBeGreaterThanOrEqual(0.9);
    }
  }, 600_000);

  it('leads across the line wherever a path fits, not to more of the side it already served', () => {
    let across = 0, missed = 0;
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      for (const x of b.p.stationExits) {
        const from = roadNodeOf(b.p, x.railNode), v = b.p.g.nodes[from];
        const beyond = acrossLine(b.p, x.railNode, from);
        if (!beyond) continue;
        const near = walkFrom(b.before, from, 600);
        const main = walkFrom(b.before, b.q.g.nearestNode(b.q.centre, b.q.size), Infinity);
        if (!b.q.g.nodesNear(v, 300).some((n) => main.has(n) && !near.has(n) && isStreetNode(b.q, n) && beyond(b.q.g.nodes[n]))) continue;
        if (beyond(b.p.g.nodes[x.to])) across++; else missed++;
      }
    }
    console.log(`far side cut off: ${across} led across, ${missed} only to the near side`);
    expect(across).toBeGreaterThan(140);
    expect(missed / (across + missed)).toBeLessThan(0.03);
    // one that had gone to its own side, with streets across the line 153 m away
    const b = build(1211232, 15000);
    const rail = b.p.rail.nodes.find((n) => n.station?.name === 'Strathton Station')!;
    const from = roadNodeOf(b.p, rail.id), beyond = acrossLine(b.p, rail.id, from)!;
    const there = b.q.g.nodesNear(b.p.g.nodes[from], 300).filter((n) => isStreetNode(b.q, n) && beyond(b.q.g.nodes[n]));
    const now = walkFrom(b.walk, from, 600);
    expect(there.length).toBeGreaterThan(0);
    expect(there.filter((n) => !now.has(n))).toEqual([]);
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

describe('which side of the line', () => {
  // a line east through a station at 500,500 that bends to the north 100 m on; the first way out goes south (+y)
  const place = (ways: Vec2[], extra: { a: number; b: number; pts: Vec2[] }[] = []) => {
    const g = new RoadGraph(1000);
    for (const w of ways) g.addPolyline([{ x: 500, y: 500 }, w], 'footpath', 3, { snap: 1.2 });
    const nodes = [{ x: 300, y: 500 }, { x: 500, y: 500 }, { x: 600, y: 500 }, { x: 600, y: 100 }, { x: 500, y: 900 }];
    const edges = [[0, 1], [2, 1], [2, 3]].map(([a, b]) => ({ a, b, pts: [nodes[a], nodes[b]] }));
    const p = { transitRoads: g, rail: { nodes, edges: [...edges, ...extra] } } as unknown as Pipeline;
    return acrossLine(p, 1, g.nearestNode({ x: 500, y: 500 }, 5));
  };

  it('follows the line round a bend', () => {
    const across = place([{ x: 500, y: 560 }])!;
    expect(across({ x: 450, y: 450 })).toBe(true);
    expect(across({ x: 450, y: 550 })).toBe(false);
    expect(across({ x: 580, y: 300 })).toBe(true);
    expect(across({ x: 640, y: 300 })).toBe(false);
  });

  it('has no answer at a junction, or with ways to both sides', () => {
    expect(place([{ x: 500, y: 560 }, { x: 500, y: 440 }])).toBeNull();
    expect(place([{ x: 500, y: 560 }], [{ a: 1, b: 4, pts: [{ x: 500, y: 500 }, { x: 500, y: 900 }] }])).toBeNull();
  });
});

describe('laying a way out', () => {
  // flat dry ground with no railway: one building 3 m north of the line the path wants, and a stub footpath ending 1.1 m
  // north of it, which adding the path would bend it to meet
  const ground = (extra: (g: RoadGraph) => void = () => {}) => {
    const g = new RoadGraph(1000);
    extra(g);
    const house: Plot = {
      id: 'h', streetId: 's', side: 1, s0: 0, s1: 10, districtId: 0, type: 'semi', address: { street: 's' }, dwellings: 1, businessUnits: 0, seed: 1,
      footprint: [{ x: 145, y: 503 }, { x: 155, y: 503 }, { x: 155, y: 510 }, { x: 145, y: 510 }],
    };
    const plots = new SpatialGrid<Plot>(1000, 50);
    plots.insert(house, polyBox(house.footprint));
    const p = { size: 1000, g, rail: { edges: [] }, w: { isWater: () => false, segmentWet: () => false } } as unknown as Pipeline;
    return { g, field: new Field(p, { x: 100, y: 500 }, plots, { minX: 0, minY: 0, maxX: 1000, maxY: 1000 }) };
  };
  const straight = [[{ x: 100, y: 500 }, { x: 200, y: 500 }]];
  const round = [[{ x: 100, y: 500 }, { x: 150, y: 490 }, { x: 200, y: 500 }]];
  const stub = (g: RoadGraph) => { g.addPolyline([{ x: 150, y: 501.1 }, { x: 150, y: 480 }], 'footpath', 3, { snap: 1.2 }); };

  it('takes the next line when joining a node would bend the first into a building, and adds nothing of the first', () => {
    const none = ground(stub);
    expect(lay(none.g, none.field, [straight])).toBeNull();
    expect(none.g.edges.length).toBe(1);
    const { g, field } = ground(stub);
    const ids = lay(g, field, [straight, round])!;
    expect(ids.length).toBe(2);
    expect(ids.flatMap((id) => g.edges[id].pts).some((q) => q.y === 490)).toBe(true);
  });

  it('refuses a line it cannot lay in one piece', () => {
    const { g, field } = ground((h) => { h.addPolyline([{ x: 100, y: 500 }, { x: 200, y: 500 }], 'footpath', 3, { snap: 1.2 }); });
    expect(lay(g, field, [straight])).toBeNull();
    expect(g.edges.length).toBe(1);
  });
});
