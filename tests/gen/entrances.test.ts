import { describe, it, expect } from 'vitest';
import { generateCity, hashCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildEntrances, Siter } from '../../src/gen/entrances';
import { RoadGraph } from '../../src/gen/roadgraph';
import { formatAddress } from '../../src/gen/addressing';
import { railRoutes } from '../../src/gen/transit/rail';
import { planUnderground } from '../../src/gen/transit/underground';
import type { UndergroundPlan } from '../../src/gen/transit/underground';
import { planTrams } from '../../src/gen/transit/tram';
import { buildWalkGraph, walkFrom } from '../../src/transit/walk';
import { convexOverlap, dist, pointInPolygon, projectToPolyline, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { Plot, TransitStop } from '../../src/model/types';
import { plotFootprintViolations } from './helpers';

const SMALL = [3000, 4000].flatMap((size) => [1, 2, 4].map((seed) => [seed, size] as const));
const FULL = [1, 2, 4, 1211232].map((seed) => [seed, 15000] as const);
const ALL = [...SMALL, ...FULL];

interface Built {
  p: Required<Pipeline>;
  /** The subway and rail stops as planned on the city as it stood after the transfers stage. */
  before: { rail: TransitStop[]; ug: UndergroundPlan; tram: TransitStop[] };
  entrances: Plot[];
  /** Station stop id -> its platform position. */
  platforms: Map<string, Vec2>;
}

const cache = new Map<string, Built>();
function build(seed: number, size: number): Built {
  const key = `${seed}@${size}`;
  let c = cache.get(key);
  if (c) return c;
  let before!: Built['before'];
  const p = runPipeline(seed, {
    size,
    before: (stage, q) => {
      if (stage !== 'entrances') return;
      const x = q as Required<Pipeline>;
      const rail = railRoutes(x.rail, x.transfers).stops;
      const ug = planUnderground(seed, x, rail);
      before = { rail, ug, tram: planTrams(seed, x, [...rail, ...ug.stops]).stops };
    },
  }) as Required<Pipeline>;
  const platforms = new Map<string, Vec2>();
  for (const s of before.ug.stops) platforms.set(s.id, s.at);
  for (const n of p.rail.nodes) if (n.station?.underground) platforms.set(`r${n.id}`, { x: n.x, y: n.y });
  c = { p, before, platforms, entrances: p.plots.filter((q) => q.entrance) };
  cache.set(key, c);
  return c;
}

/** A street (not a motorway or a footpath) runs within r of the point. */
const streetWithin = (b: Built, at: Vec2, r: number): boolean => b.p.g.edges.some((e) =>
  !b.p.g.isRemoved(e.id) && e.cls !== 'motorway' && e.cls !== 'footpath' && projectToPolyline(e.pts, at).dist <= r);

const isHost = (p: Plot): boolean => p.type === 'tenement' || p.type === 'shop_with_flats';
const side = (a: Vec2, b: Vec2): number => dist(a, b);

describe('station entrances', () => {
  it('every station has exactly one entrance', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const stops = b.entrances.map((q) => q.entrance!.stop).sort();
      expect(stops, `${seed}@${size}`).toEqual([...b.platforms.keys()].sort());
      for (const q of b.entrances) expect(q.entrance!.line).toBe(q.entrance!.stop.startsWith('u') ? 'subway' : 'rail');
      expect(new Set(b.p.plots.map((q) => q.id)).size, `${seed}@${size} plot ids`).toBe(b.p.plots.length);
    }
  }, 600_000);

  // At full size a platform with no street near takes open ground within 120 m; small cities may need up to 250 m.
  it('entrances are close to their platforms', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      let beyond = 0, worst = 0;
      for (const q of b.entrances) {
        const at = b.platforms.get(q.entrance!.stop)!;
        const d = dist(q.entrance!.door, at);
        if (d > 60) beyond++;
        if (d > worst) worst = d;
        expect(d, `${seed}@${size} ${q.id}`).toBeLessThanOrEqual(size === 15000 ? 120 : 250);
      }
      console.log(`${seed}@${size}: ${b.entrances.length} stations, ${beyond} beyond 60 m, farthest ${worst.toFixed(1)} m`);
    }
  }, 600_000);

  it('a station with no street near gets a building on open ground by its platform', () => {
    const b = build(1211232, 15000);
    const u6 = b.entrances.find((q) => q.entrance!.stop === 'u6')!;
    const at = b.platforms.get('u6')!;
    expect(streetWithin(b, at, 250)).toBe(false);
    expect(u6.type).toBe('underground_entrance');
    expect(dist(u6.entrance!.door, at)).toBeLessThanOrEqual(60);
  }, 600_000);

  it('hosts keep their type and number; own buildings do not', () => {
    for (const [seed, size] of ALL) {
      for (const q of build(seed, size).entrances) {
        const what = `${seed}@${size} ${q.id}`;
        expect(q.address.name, what).toMatch(q.entrance!.line === 'subway' ? / subway station$/ : /( Station| Central)$/);
        if (isHost(q)) {
          expect(q.address.number, what).toBeDefined();
        } else {
          expect(q.type, what).toBe('underground_entrance');
          expect(q.address.number, what).toBeUndefined();
          expect(q.address.numberTo, what).toBeUndefined();
          expect(q.dwellings, what).toBe(0);
          const w = side(q.footprint[0], q.footprint[1]), d = side(q.footprint[0], q.footprint[3]);
          expect(w, what).toBeGreaterThanOrEqual(10 - 1e-6);
          expect(w, what).toBeLessThanOrEqual(14 + 1e-6);
          expect(d, what).toBeGreaterThanOrEqual(8 - 1e-6);
          expect(d, what).toBeLessThanOrEqual(12 + 1e-6);
        }
      }
    }
  }, 600_000);

  it('both kinds occur in each full-size city', () => {
    for (const [seed, size] of FULL) {
      const e = build(seed, size).entrances;
      expect(e.some(isHost), `${seed} host`).toBe(true);
      expect(e.some((q) => q.type === 'underground_entrance'), `${seed} own`).toBe(true);
    }
  }, 600_000);

  it('no entrance building overlaps a plot, road, water, the rail corridor or an open space', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const bad: string[] = [];
      for (const q of b.entrances) {
        for (const o of b.p.plots) {
          if (o !== q && dist(o.footprint[0], q.footprint[0]) < 400 && convexOverlap(q.footprint, o.footprint)) bad.push(`${q.id}~${o.id}`);
        }
      }
      bad.push(...plotFootprintViolations(b.p, b.entrances.filter((q) => q.type === 'underground_entrance')));
      expect(bad, `${seed}@${size}`).toEqual([]);
    }
  }, 600_000);

  it('the door is on the footprint front edge', () => {
    for (const [seed, size] of ALL) {
      for (const q of build(seed, size).entrances) {
        const [a, b] = q.footprint;
        const off = projectToPolyline([a, b], q.entrance!.door).dist;
        expect(off, `${seed}@${size} ${q.id}`).toBeLessThanOrEqual(0.01);
      }
    }
  }, 600_000);

  it('stations, subway routes and tram stops do not move', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const what = `${seed}@${size}`;
      const pick = (s: TransitStop[]) => s.map((x) => ({ id: x.id, name: x.name, at: x.at }));
      const stops = b.p.transit.stops;
      expect(pick(stops.filter((s) => s.id.startsWith('u'))), what).toEqual(pick(b.before.ug.stops));
      expect(pick(stops.filter((s) => s.id.startsWith('r'))), what).toEqual(pick(b.before.rail));
      expect(pick(stops.filter((s) => s.id.startsWith('t'))), what).toEqual(pick(b.before.tram));
      expect(b.p.transit.routes.filter((r) => r.mode === 'underground'), what).toEqual(b.before.ug.routes);
    }
  }, 600_000);

  // the old node is not kept to save a walk between stations: only a door with no walkable, dry node on its side of the
  // track keeps it
  it('every station is entered from the nearest open walkable node by its door', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const wg = buildWalkGraph(b.p.g);
      const stops = new Map(b.p.transit.stops.map((s) => [s.id, s]));
      for (const s of [...b.before.rail, ...b.before.ug.stops]) {
        const q = b.entrances.find((e) => e.entrance!.stop === s.id);
        if (!q) continue;
        const door = q.entrance!.door, at = b.platforms.get(s.id)!;
        const reach = walkFrom(wg, s.entrance, 4 * size);
        const open = (id: number): boolean => {
          const n = b.p.g.nodes[id];
          return reach.has(id) && b.p.w.region(n) === b.p.w.region(at) && !b.p.w.segmentWet(at, n) && !b.p.w.segmentWet(door, n)
            && !b.p.rail.edges.some((e) => !e.tunnel && e.pts.slice(1).some((v, i) => segIntersect(door, n, e.pts[i], v) !== null));
        };
        let want = s.entrance, best = Infinity;
        // the nodes there were when the entrance was chosen: the second station exits, added after, cut streets at new ones
        for (const id of b.p.g.nodesNear(door, 400).filter((n) => n < b.p.transitRoads.nodes.length)) {
          const d = dist(b.p.g.nodes[id], door);
          if ((d < best || (d === best && id < want)) && open(id)) { want = id; best = d; }
        }
        expect(stops.get(s.id)!.entrance, `${seed}@${size} ${s.id}`).toBe(want);
      }
    }
  }, 600_000);

  it('the road node is walkable from the old one, with no water between it and the platform', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const wg = buildWalkGraph(b.p.g);
      const stops = new Map(b.p.transit.stops.map((s) => [s.id, s]));
      for (const s of [...b.before.rail, ...b.before.ug.stops]) {
        if (!b.platforms.has(s.id)) continue;
        const node = stops.get(s.id)!.entrance;
        if (node === s.entrance) continue;
        expect(walkFrom(wg, s.entrance, 4 * size).has(node), `${seed}@${size} ${s.id} walk`).toBe(true);
        expect(b.p.w.segmentWet(b.platforms.get(s.id)!, b.p.g.nodes[node]), `${seed}@${size} ${s.id} water`).toBe(false);
      }
    }
  }, 600_000);

  it('no surface track lies between the door and a road node the station was moved to', () => {
    // 13@6000 and 73@4000 have a node by the door on the far side of the track
    for (const [seed, size] of [...ALL, [13, 6000], [73, 4000]] as const) {
      const b = build(seed, size);
      const old = new Map([...b.before.rail, ...b.before.ug.stops].map((s) => [s.id, s.entrance]));
      const now = new Map(b.p.transit.stops.map((s) => [s.id, s.entrance]));
      for (const q of b.entrances) {
        const node = now.get(q.entrance!.stop);
        if (node === undefined || node === old.get(q.entrance!.stop)) continue;
        const across = b.p.rail.edges.some((e) => !e.tunnel && e.pts.slice(1).some((v, i) => segIntersect(q.entrance!.door, b.p.g.nodes[node], e.pts[i], v) !== null));
        expect(across, `${seed}@${size} ${q.entrance!.stop}`).toBe(false);
      }
    }
  }, 600_000);

  it('the station is entered from a road node by its door', () => {
    for (const [seed, size] of ALL) {
      const b = build(seed, size);
      const stops = new Map(b.p.transit.stops.map((s) => [s.id, s]));
      for (const q of b.entrances) {
        const node = stops.get(q.entrance!.stop)?.entrance;
        if (node === undefined) continue;
        expect(dist(b.p.g.nodes[node], q.entrance!.door), `${seed}@${size} ${q.id}`).toBeLessThan(300);
        const t = b.p.transfers.find((x) => x.railNode !== undefined && `r${x.railNode}` === q.entrance!.stop);
        if (t) expect(t.roadNode).toBe(node);
      }
    }
  }, 600_000);

  it('addresses name the station, but not for the flats above it', () => {
    let hosts = 0, own = 0;
    for (const [seed, size] of FULL) {
      for (const q of build(seed, size).entrances) {
        const name = q.address.name!;
        if (isHost(q)) {
          hosts++;
          const num = q.address.numberTo !== undefined ? `${q.address.number}–${q.address.numberTo}` : `${q.address.number}`;
          expect(formatAddress(q)).toBe(`${name}, ${num} ${q.address.street}`);
          expect(formatAddress(q, '1/2')).toBe(`1/2, ${num} ${q.address.street}`);
        } else {
          own++;
          expect(formatAddress(q)).toBe(`${name}, ${q.address.street}`);
        }
      }
    }
    expect(hosts).toBeGreaterThan(0);
    expect(own).toBeGreaterThan(0);
  }, 600_000);

  it('Glenfield at 1211232 has its own entrance building', () => {
    const b = build(1211232, 15000);
    const stop = b.p.transit.stops.find((s) => s.id.startsWith('u') && s.name === 'Glenfield')!;
    const e = b.entrances.find((q) => q.entrance!.stop === stop.id)!;
    expect(e.address.name).toBe('Glenfield subway station');
    expect(b.p.plots.filter((q) => q !== e && pointInPolygon(e.entrance!.door, q.footprint)).map((q) => q.id)).toEqual([]);
  }, 600_000);

  it('Glenfield is on Douglas Road about 65 m from its platform; the villa at 4 keeps its house and number', () => {
    const b = build(1211232, 15000);
    const stop = b.p.transit.stops.find((s) => s.id.startsWith('u') && s.name === 'Glenfield')!;
    const e = b.entrances.find((q) => q.entrance!.stop === stop.id)!;
    expect(e.address.street).toBe('Douglas Road');
    const d = dist(e.entrance!.door, b.platforms.get(stop.id)!);
    expect(d).toBeGreaterThan(55);
    expect(d).toBeLessThan(75);
    const villa = b.p.plots.filter((q) => q.address.street === 'Douglas Road' && q.address.number === 4);
    expect(villa.map((q) => [q.type, q.entrance])).toEqual([['villa', undefined]]);
  }, 600_000);

  // a platform on a dry cell of the rail corridor with water 2 m off: nothing on the usual ladder can be built
  it('a station hemmed in by track and water still gets an entrance (seed 46, size 2000)', () => {
    const b = build(46, 2000);
    expect(b.entrances.map((q) => q.entrance!.stop).sort()).toEqual([...b.platforms.keys()].sort());
    const bad: string[] = [];
    for (const q of b.entrances) for (const o of b.p.plots) if (o !== q && convexOverlap(q.footprint, o.footprint)) bad.push(`${q.id}~${o.id}`);
    bad.push(...plotFootprintViolations(b.p, b.entrances.filter((q) => q.type === 'underground_entrance')));
    expect(bad).toEqual([]);
  }, 600_000);

  it('the hash covers the entrance', () => {
    const c = generateCity(2, { size: 3000 });
    const h = hashCity(c);
    const e = c.plots.find((q) => q.entrance)!.entrance!;
    const stop = e.stop, x = e.door.x;
    e.stop = `${stop}x`;
    expect(hashCity(c)).not.toBe(h);
    e.stop = stop;
    e.door.x += 0.01;
    expect(hashCity(c)).not.toBe(h);
    e.door.x = x;
    expect(hashCity(c)).toBe(h);
  }, 120_000);
});

// ---- the siting ladder, on a hand-built world: flat dry ground, one east-west street 8 m wide along y = 500

const SIZE = 1000;
function world(plots: Plot[], street = true): Required<Pipeline> {
  const g = new RoadGraph(SIZE);
  const line = [{ x: 100, y: 500 }, { x: 900, y: 500 }];
  const edgeIds = street ? g.addPolyline(line, 'local', 8) : [];
  return {
    size: SIZE, g, plots, openSpaces: [], universities: [], shopping: [], transfers: [], districts: [], centre: { x: 500, y: 500 },
    t: { size: SIZE, cell: 10, w: 101, h: 101, height: new Float32Array(101 * 101) },
    w: { bodies: [], isWater: () => false, segmentWet: () => false, region: () => 0 },
    rail: { nodes: [], edges: [], lines: [], corridor: () => false },
    districtAt: () => 0,
    streets: street ? [{ id: 's1', name: 'Test Street', word: 'Street', edgeIds, line, length: 800, cls: 'local', districtId: 0, scale: 5, skip13: false }] : [],
  } as unknown as Required<Pipeline>;
}

/** A tenement on the north side of the street, its frontage starting at x0 (flat 0/1 is at that end). */
const tenement = (id: string, x0: number): Plot => ({
  id, streetId: 's1', side: 1, s0: x0 - 100, s1: x0 - 84, districtId: 0, type: 'tenement', seed: 7,
  footprint: [{ x: x0, y: 494 }, { x: x0 + 16, y: 494 }, { x: x0 + 16, y: 474 }, { x: x0, y: 474 }],
  address: { street: 'Test Street', number: 1 }, dwellings: 0, businessUnits: 0,
});

const station = (at: Vec2) => ({ stop: 'u1', line: 'subway' as const, name: 'Test subway station', at, node: 0 });
const site = (plots: Plot[], at: Vec2): Plot => new Siter(1, world(plots), [station(at)]).site(station(at));

describe('siting order', () => {
  const at = { x: 500, y: 515 };

  it('a host beats free frontage within a reach, even when the frontage is nearer', () => {
    const host = tenement('host', 540);
    const got = site([host], at);
    expect(got).toBe(host);
    expect(got.type).toBe('tenement');
    expect(dist(got.entrance!.door, at)).toBeGreaterThan(40);
  });

  it('everything within 60 m is tried before anything within 120 m', () => {
    const got = site([tenement('far', 590)], at); // its door is about 95 m away
    expect(got.type).toBe('underground_entrance');
    expect(dist(got.entrance!.door, at)).toBeLessThanOrEqual(60);
  });

  /** A house, or a vacant plot, on the north side of the street, as `tenement`. */
  const villa = (id: string, x0: number): Plot => ({ ...tenement(id, x0), type: 'villa', dwellings: 1 });
  const gap = (id: string, x0: number): Plot => ({ ...tenement(id, x0), type: 'gap_site' });
  /** A platform 80 m south of the street: nothing with a door on it is within 60 m. */
  const back = { x: 500, y: 586 };

  it('between 60 and 120 m, free frontage nearer than a host is taken', () => {
    const host = tenement('host', 580); // about 115 m away
    const got = site([host], back);
    expect(got.type).toBe('underground_entrance');
    expect(host.entrance).toBeUndefined();
    expect(dist(got.entrance!.door, back)).toBeGreaterThan(60);
    expect(dist(got.entrance!.door, back)).toBeLessThan(100);
  });

  it('between 60 and 120 m, a host or a gap site nearer than free frontage is taken', () => {
    // the plot is on the platform's side of the street, standing well back of the building line: nearer than any new front
    const south = (q: Plot): Plot => ({ ...q, side: -1, footprint: q.footprint.map((v) => ({ x: v.x, y: 1004 - v.y })) });
    for (const plot of [south(tenement('host', 498)), south(gap('gap', 492))]) {
      const got = site([plot], { x: 501, y: 586 });
      expect(got, plot.id).toBe(plot);
      expect(dist(got.entrance!.door, back)).toBeGreaterThan(60);
    }
  });

  it('open ground within 120 m is taken before a house', () => {
    // no street frontage within 120 m of this platform, but a villa stands on it
    const far = { x: 500, y: 640 };
    const house = { ...villa('v', 492), footprint: [{ x: 492, y: 561 }, { x: 508, y: 561 }, { x: 508, y: 581 }, { x: 492, y: 581 }] };
    const got = site([house], far);
    expect(got).not.toBe(house);
    expect(house.type).toBe('villa');
    expect(dist(got.entrance!.door, far)).toBeLessThanOrEqual(120);
  });

  it('free frontage between 60 and 120 m is taken before a house within 60 m', () => {
    const house = villa('v', 492);
    const got = site([house], { x: 500, y: 420 });
    expect(got).not.toBe(house);
    expect(house.type).toBe('villa');
  });

  it('takes the nearest of a kind', () => {
    const near = tenement('z-near', 520), far = tenement('a-far', 540);
    expect(site([far, near], at)).toBe(near);
    expect(far.entrance).toBeUndefined();
  });

  it('a house is taken only when nothing else fits within 120 m', () => {
    // open spaces on every side of the platform leave no frontage or open ground: only the villa's own plot
    const house = villa('v', 492);
    const w = world([house]);
    w.openSpaces = [
      { polygon: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 470 }, { x: 0, y: 470 }] },
      { polygon: [{ x: 0, y: 470 }, { x: 492, y: 470 }, { x: 492, y: 1000 }, { x: 0, y: 1000 }] },
      { polygon: [{ x: 508, y: 470 }, { x: 1000, y: 470 }, { x: 1000, y: 1000 }, { x: 508, y: 1000 }] },
      { polygon: [{ x: 492, y: 505 }, { x: 508, y: 505 }, { x: 508, y: 1000 }, { x: 492, y: 1000 }] },
    ] as typeof w.openSpaces;
    const got = new Siter(1, w, [station(at)]).site(station(at));
    expect(got).toBe(house);
    expect(got.type).toBe('underground_entrance');
  });

  it('gets through a pipeline with no subway stops and no stations', () => {
    const p = world([], false);
    const plan = buildEntrances(1, p);
    expect(plan.stops).toEqual([]);
    expect(p.plots).toEqual([]);
  });
});
