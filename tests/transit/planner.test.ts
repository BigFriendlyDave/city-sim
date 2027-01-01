import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildJourneyGraph, planJourney, snapPoint } from '../../src/transit/planner';
import type { Journey, JourneyGraph, Leg } from '../../src/transit/planner';
import { buildWalkGraph, walkPath } from '../../src/transit/walk';
import type { WalkGraph } from '../../src/transit/walk';
import { makeRng } from '../../src/core/rng';
import type { City, Plot } from '../../src/model/types';
import type { Vec2 } from '../../src/core/geom';
import type { Water } from '../../src/gen/water';

let city: City, g: JourneyGraph, wg: WalkGraph, w: Water, buildMs = Infinity;
const pairs: [Vec2, Vec2][] = [];
const WALK_MPM = 5000 / 60; // metres per minute
const d = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

beforeAll(() => {
  city = generateCity(1);
  w = (runPipeline(1, { until: 'water' }) as Pipeline).w;
  for (let i = 0; i < 2; i++) {
    const t0 = performance.now();
    g = buildJourneyGraph(city);
    buildMs = Math.min(buildMs, performance.now() - t0);
  }
  wg = buildWalkGraph(city.roads);
  const rng = makeRng(77);
  const centroid = (i: number): Vec2 => {
    const f = city.plots[i].footprint;
    return { x: (f[0].x + f[1].x + f[2].x + f[3].x) / 4, y: (f[0].y + f[1].y + f[2].y + f[3].y) / 4 };
  };
  while (pairs.length < 20) {
    const a = centroid(Math.floor(rng.next() * city.plots.length)), b = centroid(Math.floor(rng.next() * city.plots.length));
    if (d(a, b) > 1500 && d(a, b) < 8000) pairs.push([a, b]);
  }
}, 600_000);

/** Pure walking time between two points, through their snapped nodes. */
function walkOnly(a: Vec2, b: Vec2): number {
  const sa = snapPoint(g, a)!, sb = snapPoint(g, b)!;
  const p = walkPath(wg, sa.node, sb.node, 1e9)!;
  return (sa.metres + p.metres + sb.metres) / WALK_MPM;
}

describe('journey planner', () => {
  it('walk-only for a short trip', () => {
    const a = city.roads.nodes[city.roads.edges.find((e) => e.cls === 'local')!.a];
    const near = walkPath(wg, a.id, a.id, 0)!;
    expect(near.metres).toBe(0);
    // a node about 300 m away by road
    let target = -1, best = Infinity;
    for (const n of city.roads.nodes) { const x = Math.abs(d(n, a) - 300); if (x < best) { best = x; target = n.id; } }
    const j = planJourney(g, a, city.roads.nodes[target])!;
    expect(j.legs.every((l) => l.kind === 'walk')).toBe(true);
    const metres = walkPath(wg, a.id, target, 1e9)!.metres;
    expect(Math.abs(j.minutes - metres / WALK_MPM)).toBeLessThan(1e-6);
  });

  it('never slower than walking', () => {
    for (const [a, b] of pairs) expect(planJourney(g, a, b)!.minutes).toBeLessThanOrEqual(walkOnly(a, b) + 1e-9);
  });

  it('uses the underground across the centre', () => {
    const loop = city.transit!.routes.find((r) => r.loop)!;
    const m = loop.stopIds.length;
    const at = (i: number): Vec2 => city.transit!.stops.find((s) => s.id === loop.stopIds[i])!.at;
    const j = planJourney(g, at(0), at(Math.floor(m / 2)))!;
    expect(j.legs.some((l) => l.kind === 'ride' && city.transit!.routes.find((r) => r.id === l.routeId)!.mode === 'underground')).toBe(true);
    expect(j.minutes).toBeLessThan(walkOnly(at(0), at(Math.floor(m / 2))));
  });

  it('waits are half the headway, before each ride', () => {
    for (const [a, b] of pairs) {
      const j = planJourney(g, a, b)!;
      j.legs.forEach((l, i) => {
        if (l.kind === 'wait') {
          expect(l.minutes).toBe(city.transit!.routes.find((r) => r.id === l.routeId)!.headway / 2);
          const next = j.legs[i + 1];
          expect(next.kind === 'ride' && next.routeId === l.routeId && next.board === l.stopId).toBe(true);
        }
        if (l.kind === 'ride') expect(j.legs[i - 1]?.kind).toBe('wait');
      });
    }
  });

  it('ride legs are consistent', () => {
    let rides = 0;
    for (const [a, b] of pairs) {
      const j = planJourney(g, a, b)!;
      for (const l of j.legs) {
        if (l.kind !== 'ride') continue;
        rides++;
        const r = city.transit!.routes.find((x) => x.id === l.routeId)!;
        const m = r.stopIds.length;
        const i0 = r.stopIds.indexOf(l.board), i1 = r.stopIds.indexOf(l.alight);
        const fwd = r.loop ? (i1 - i0 + m) % m : i1 - i0, back = r.loop ? (i0 - i1 + m) % m : i0 - i1;
        const n = fwd > 0 && (!r.loop || l.stops === fwd) ? fwd : back;
        expect(l.stops).toBe(n);
        let sum = 0;
        for (let s = 0; s < n; s++) {
          const k = fwd === n ? (i0 + s) % m : (i0 - s - 1 + m) % m;
          sum += r.minutes[k];
        }
        expect(Math.abs(l.minutes - sum)).toBeLessThan(1e-9);
        expect(d(l.path[0], city.transit!.stops.find((s) => s.id === l.board)!.at)).toBeLessThan(1e-6);
        expect(d(l.path[l.path.length - 1], city.transit!.stops.find((s) => s.id === l.alight)!.at)).toBeLessThan(1e-6);
      }
      expect(Math.abs(j.minutes - j.legs.reduce((s, l) => s + l.minutes, 0))).toBeLessThan(1e-9);
    }
    expect(rides).toBeGreaterThan(0);
  });

  it('no ride past the destination', () => {
    for (const [a, b] of pairs) {
      const j = planJourney(g, a, b)!;
      const sb = snapPoint(g, b)!;
      let elapsed = 0;
      for (const l of j.legs) {
        if (l.kind === 'ride') {
          const r = city.transit!.routes.find((x) => x.id === l.routeId)!;
          const m = r.stopIds.length;
          const i0 = r.stopIds.indexOf(l.board);
          const fwd = r.loop ? (r.stopIds.indexOf(l.alight) - i0 + m) % m : r.stopIds.indexOf(l.alight) - i0;
          const dir = (r.loop ? fwd === l.stops : fwd > 0) ? 1 : -1;
          let t = elapsed;
          for (let s = 0; s < l.stops - 1; s++) {
            const k = dir > 0 ? (i0 + s) % m : (i0 - s - 1 + m) % m;
            t += r.minutes[k];
            const stop = city.transit!.stops.find((x) => x.id === r.stopIds[dir > 0 ? (i0 + s + 1) % m : (i0 - s - 1 + m) % m])!;
            const p = walkPath(wg, stop.entrance, sb.node, 1e9);
            if (p) expect(j.minutes).toBeLessThanOrEqual(t + (p.metres + sb.metres) / WALK_MPM + 1e-9);
          }
        }
        elapsed += l.minutes;
      }
    }
  });

  it('same place is zero', () => {
    const p = { x: city.plots[10].footprint[0].x, y: city.plots[10].footprint[0].y };
    expect(planJourney(g, p, p)).toEqual({ legs: [], minutes: 0 });
  });

  it('snaps to the same bank', () => {
    const river = city.water.find((b) => b.id === 'river')!;
    const i = Math.floor(river.centreline.length / 2);
    const c = river.centreline[i], n = river.centreline[i + 1];
    const len = d(c, n), nx = -(n.y - c.y) / len, ny = (n.x - c.x) / len;
    const half = river.width[i] / 2;
    const inWater = { x: c.x + nx * (half - 5), y: c.y + ny * (half - 5) };
    const bank = { x: c.x + nx * (half + 40), y: c.y + ny * (half + 40) };
    expect(w.isWater(inWater.x, inWater.y)).toBe(true);
    const s = snapPoint(g, inWater)!;
    expect(s).not.toBeNull();
    expect(w.region(city.roads.nodes[s.node])).toBe(w.region(bank));
  });

  it('deterministic', () => {
    const [a, b] = pairs[3];
    expect(planJourney(g, a, b)).toEqual(planJourney(g, a, b));
  });

  it('fast enough', () => {
    expect(buildMs).toBeLessThanOrEqual(1000);
    let worst = 0;
    for (const [a, b] of pairs) {
      let best = Infinity;
      for (let r = 0; r < 2; r++) { const t0 = performance.now(); planJourney(g, a, b); best = Math.min(best, performance.now() - t0); }
      worst = Math.max(worst, best);
    }
    expect(worst).toBeLessThanOrEqual(300);
  });
});

describe('snapPoint on a small city', () => {
  let c4: City, g4: JourneyGraph, w4: Water;
  beforeAll(() => {
    c4 = generateCity(1, { size: 4000 });
    w4 = (runPipeline(1, { size: 4000, until: 'water' }) as Pipeline).w;
    g4 = buildJourneyGraph(c4);
  }, 120_000);
  const at = (id: number): Vec2 => ({ x: g4.wg.xs[id], y: g4.wg.ys[id] });

  it('keeps a point by the river on its own bank', () => {
    const p = { x: 2070.7263378426433, y: 1823.9129548892379 };
    expect(w4.isWater(p.x, p.y)).toBe(false);
    const s = snapPoint(g4, p)!;
    expect(w4.region(at(s.node))).toBe(w4.region(p));
    expect(w4.segmentWet(p, at(s.node))).toBe(false);
  });

  it('random land points snap on their own bank, along a dry line', () => {
    const rng = makeRng(5);
    let n = 0, bad = 0;
    while (n < 2000) {
      const p = { x: rng.next() * c4.size, y: rng.next() * c4.size };
      if (w4.isWater(p.x, p.y)) continue;
      n++;
      const s = snapPoint(g4, p);
      if (!s) continue;
      const q = at(s.node);
      if (w4.region(q) !== w4.region(p) || w4.segmentWet(p, q)) bad++;
    }
    expect(bad).toBe(0);
  });
});

describe('buses in the planner', () => {
  it('plans with buses quickly', () => {
    const c = generateCity(1, { size: 15000 });
    const g = buildJourneyGraph(c);
    const trips: [Vec2, Vec2][] = [[{ x: 2000, y: 2000 }, { x: 13000, y: 12000 }], [{ x: 7500, y: 1500 }, { x: 7500, y: 13500 }], [{ x: 1500, y: 7500 }, { x: 13500, y: 7000 }]];
    let rodeBus = false;
    for (const [a, b] of trips) {
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        const j = planJourney(g, a, b);
        best = Math.min(best, performance.now() - t);
        if (j?.legs.some((l) => l.kind === 'ride' && l.routeId.startsWith('B'))) rodeBus = true;
      }
      expect(best).toBeLessThanOrEqual(100);
    }
    expect(rodeBus).toBe(true);
  }, 120_000);
});

describe('journeys through a station door', () => {
  const cities = new Map<string, { c: City; g: JourneyGraph; doors: Map<string, { door: Vec2; plot: Plot; node: Vec2 }> }>();
  const load = (seed: number, size: number) => {
    const key = `${seed}@${size}`;
    let v = cities.get(key);
    if (v) return v;
    const c = generateCity(seed, { size });
    const g = buildJourneyGraph(c);
    const doors = new Map<string, { door: Vec2; plot: Plot; node: Vec2 }>();
    for (const p of c.plots) {
      const stop = p.entrance && c.transit!.stops.find((s) => s.id === p.entrance!.stop);
      if (stop) doors.set(stop.id, { door: p.entrance!.door, plot: p, node: c.roads.nodes[stop.entrance] });
    }
    v = { c, g, doors };
    cities.set(key, v);
    return v;
  };
  const centre = (p: Plot): Vec2 => ({ x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 });
  const length = (path: Vec2[]): number => path.slice(1).reduce((s, q, i) => s + d(path[i], q), 0);
  const firstRide = (j: Journey) => {
    const i = j.legs.findIndex((l) => l.kind === 'ride');
    const before = j.legs.slice(0, i).filter((l) => l.kind === 'walk').reduce((s, l) => s + l.minutes, 0);
    return { ride: j.legs[i] as Extract<Leg, { kind: 'ride' }> | undefined, before };
  };
  /**
   * A trip from station `id`'s door, along its own line only (no other line is offered, so none can be quicker), to the
   * far end of it.
   */
  const along = (v: ReturnType<typeof load>, id: string): Journey => {
    const t = v.c.transit!;
    const r = t.routes.find((x) => x.stopIds.includes(id))!;
    const i = r.stopIds.indexOf(id), m = r.stopIds.length;
    const to = r.stopIds[r.loop ? (i + Math.floor(m / 2)) % m : i < m / 2 ? m - 1 : 0];
    const g = buildJourneyGraph({ ...v.c, transit: { ...t, routes: [r] } });
    return planJourney(g, v.doors.get(id)!.door, v.doors.get(to)?.door ?? t.stops.find((s) => s.id === to)!.at)!;
  };

  for (const [seed, size] of [[4, 4000], [1211232, 15000]]) {
    it(`from every underground door a trip boards that station (${seed}@${size})`, () => {
      const v = load(seed, size);
      expect(v.doors.size).toBeGreaterThan(3);
      const bad: string[] = [];
      let rode = 0;
      for (const [id, e] of v.doors) {
        const j = along(v, id);
        const { ride, before } = firstRide(j);
        // a short low-level line can be slower than walking the whole way: then nothing at all is boarded
        if (!ride && e.plot.entrance!.line === 'rail') continue;
        rode++;
        if (ride?.board !== id || before > d(e.door, e.node) / WALK_MPM + 1e-9) bad.push(`${id} ${e.plot.address.name}: boards ${ride?.board} after ${before.toFixed(1)} min`);
      }
      expect(bad).toEqual([]);
      expect(rode).toBeGreaterThan(v.doors.size / 2);
    }, 300_000);
  }

  it('Culfield West Subway and Glenfield Subway board at once', () => {
    const v = load(1211232, 15000);
    for (const name of ['Culfield West', 'Glenfield']) {
      const id = v.c.transit!.stops.find((s) => s.id.startsWith('u') && s.name === name)!.id;
      const j = along(v, id);
      expect(j.legs[0], name).toMatchObject({ kind: 'wait', stopId: id });
    }
  }, 300_000);

  it('a point in an entrance building means its station; a host plot\'s centre does not', () => {
    const v = load(1211232, 15000);
    const far = { x: 7500, y: 7500 };
    let own = 0, host = 0;
    for (const [, e] of v.doors) {
      if (e.plot.type === 'underground_entrance') {
        own++;
        const a = planJourney(v.g, centre(e.plot), far)!, b = planJourney(v.g, e.door, far)!;
        expect(a.minutes, e.plot.id).toBeCloseTo(b.minutes + d(centre(e.plot), e.door) / WALK_MPM, 9);
      } else if (host < 4) {
        host++;
        const from = centre(e.plot), j = planJourney(v.g, from, far)!;
        const node = snapPoint(v.g, from)!.node;
        const first = j.legs[0];
        expect(first.kind, e.plot.id).toBe('walk');
        if (first.kind === 'walk') expect(first.path[1], e.plot.id).toEqual(v.c.roads.nodes[node] && { x: v.g.wg.xs[node], y: v.g.wg.ys[node] });
      }
    }
    expect(own).toBeGreaterThan(0);
    expect(host).toBeGreaterThan(0);
  }, 300_000);

  // a walk leg is walked on its drawn path at walking speed, door included, whether boarding or alighting
  it('the walk between door and road is timed, and drawn, on boarding and alighting', () => {
    const v = load(1211232, 15000);
    const ids = [...v.doors.keys()];
    const at = (p: Vec2, q: Vec2) => d(p, q) < 1e-9;
    let on = 0, off = 0;
    for (let i = 0; i < ids.length; i++) {
      // between road points some way from two stations
      const a = v.c.roads.nodes[v.c.transit!.stops.find((s) => s.id === ids[i])!.entrance];
      const b = v.c.roads.nodes[v.c.transit!.stops.find((s) => s.id === ids[(i + 7) % ids.length])!.entrance];
      const from = v.c.roads.nodes[v.g.wg.adj[v.g.wg.adjStart[a.id]]], to = v.c.roads.nodes[v.g.wg.adj[v.g.wg.adjStart[b.id]]];
      const j = planJourney(v.g, from, to)!;
      const legs = j.legs.filter((l) => l.kind !== 'wait');
      for (const [k, l] of legs.entries()) {
        if (l.kind === 'walk') expect(l.minutes).toBeCloseTo(length(l.path) / WALK_MPM, 6);
        if (l.kind !== 'ride') continue;
        const inDoor = v.doors.get(l.board), outDoor = v.doors.get(l.alight);
        const before = legs[k - 1], after = legs[k + 1];
        if (inDoor && before?.kind === 'walk') { expect(at(before.to, inDoor.door), `${i} board ${l.board}`).toBe(true); on++; }
        if (outDoor && after?.kind === 'walk') { expect(at(after.from, outDoor.door), `${i} alight ${l.alight}`).toBe(true); off++; }
      }
      expect(j.minutes).toBeCloseTo(j.legs.reduce((s, l) => s + l.minutes, 0), 9);
    }
    expect(on).toBeGreaterThan(5);
    expect(off).toBeGreaterThan(5);
  }, 300_000);
});

describe('a second station exit', () => {
  it('walks North Culfield Station to Culfield West Subway along the new path, in 5 minutes at most', () => {
    const c = generateCity(1211232), p = runPipeline(1211232, { until: 'entrances' }) as Required<Pipeline>;
    const jg = buildJourneyGraph(c);
    const station = c.rail.nodes.find((n) => n.station?.name === 'North Culfield Station')!;
    const stop = p.underground.stops.find((s) => s.name === 'Culfield West')!;
    const door = c.plots.find((pl) => pl.entrance?.stop === stop.id)!.entrance!.door;
    const exit = p.stationExits.find((x) => x.railNode === station.id)!;
    // the walk the planner should find: by road from the station's node to the stop's, then straight to its door
    const from = c.transfers.find((t) => t.kind === 'station_entrance' && t.railNode === station.id)!.roadNode;
    const road = walkPath(buildWalkGraph(c.roads), from, stop.entrance, 1e9)!;
    const minutes = (d(station, c.roads.nodes[from]) + road.metres + d(c.roads.nodes[stop.entrance], door)) / WALK_MPM;

    // the points the search box gives for the two
    const j = planJourney(jg, { x: station.x, y: station.y }, door)!;
    expect(j.legs.map((l) => l.kind)).toEqual(['walk']);
    expect(j.minutes).toBeCloseTo(minutes, 6);
    expect(j.minutes).toBeLessThanOrEqual(5);
    const path = (j.legs[0] as Extract<Leg, { kind: 'walk' }>).path;
    for (const id of exit.edgeIds) {
      for (const q of c.roads.edges[id].pts) expect(path.some((w) => d(w, q) < 1e-6), `edge ${id}`).toBe(true);
    }
  }, 600_000);
});
