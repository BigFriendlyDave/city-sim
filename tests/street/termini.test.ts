import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { hashCity } from '../../src/core/hash';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { carsOn } from '../../src/street/cars';
import { platformsOf } from '../../src/street/platforms';
import { RAIL_TRACK, buildScene, worldOf } from '../../src/street/scene';
import { placeOn, runningOn, trainServices } from '../../src/street/services';
import { relay, relayPath, relayTransit } from '../../src/street/termini';
import type { Relaid } from '../../src/street/termini';

// North Westerley Central, where lines from the west, the north and the east all end
let made: City, laid: Relaid, city: City, before: ReturnType<typeof hashCity>, hall: RailNode;
beforeAll(() => {
  made = generateCity(1211232, { size: 15000 });
  before = hashCity(made);
  laid = relay(made);
  city = { ...made, rail: laid.rail, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
  hall = city.rail.nodes.find((n) => n.hall)!;
}, 120_000);

const lanes = () => hall.hall!.lanes.map((l) => ({ ...l, e: city.rail.edges.find((e) => e.id === l.edge)! }));

describe('a station whose lines all end there', () => {
  it('leaves the city as it was generated', () => {
    expect(hashCity(made)).toBe(before);
    expect(laid.swaps).toHaveLength(3);
    expect(made.rail.nodes.some((n) => n.hall)).toBe(false);
  });

  it('has its lines side by side at the platforms', () => {
    expect(hall.station!.name).toBe('North Westerley Central');
    const { along } = hall.hall!, off = lanes().map(({ e, end }) => {
      const [a, b] = e.pts, l = dist(a, b);
      expect(((b.x - a.x) * along.x + (b.y - a.y) * along.y) / l).toBeCloseTo(end, 6);
      return (a.x - hall.x) * -along.y + (a.y - hall.y) * along.x;
    });
    expect(off[1] - off[0]).toBeCloseTo(12.9, 6);
    expect(off[2] - off[1]).toBeCloseTo(12.9, 6);
  });

  it('joins every line up without a gap, turning gently', () => {
    const at = new Map(city.rail.nodes.map((n) => [n.id, n]));
    for (const e of city.rail.edges) for (const [id, p] of [[e.a, e.pts[0]], [e.b, e.pts[e.pts.length - 1]]] as [number, Vec2][]) {
      const n = at.get(id)!;
      expect(n).toBeDefined();
      if (!n.hall) expect(dist(n, p)).toBeLessThan(0.01);
    }
    for (const l of city.rail.lines) for (const id of l.nodeIds) expect(at.has(id)).toBe(true);
    for (const { pts } of laid.swaps) for (let i = 2; i + 1 < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1], u = dist(a, b), v = dist(b, c);
      const turn = Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) / (u * v);
      expect((turn * 2) / (Math.min(u, 20) + v)).toBeLessThan(1 / 55);
    }
  });

  it('keeps off buildings and roads, and crosses water only by bridge', () => {
    const near = (p: Vec2): boolean => dist(p, hall) < 900, plots = made.plots.filter((q) => q.type !== 'gap_site' && near(q.footprint[0])), roads = made.roads.edges.filter((r) => r.cls !== 'footpath' && r.pts.some(near));
    for (const { pts } of laid.swaps) for (let i = 1; i < pts.length; i++) for (let k = 0; k < 4; k++) {
      const p = { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * k) / 4, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * k) / 4 };
      for (const q of plots) {
        expect(pointInPolygon(p, q.footprint)).toBe(false);
        expect(projectToPolyline([...q.footprint, q.footprint[0]], p).dist).toBeGreaterThan(3);
      }
      for (const r of roads) expect(projectToPolyline(r.pts, p).dist).toBeGreaterThan(r.width / 2 + 3);
    }
    for (const e of city.rail.edges) if (!e.bridge && !e.tunnel && made.rail.edges.find((o) => o.id === e.id)!.pts !== e.pts) {
      for (const p of e.pts) for (const w of made.water) expect(pointInPolygon(p, w.polygon)).toBe(false);
    }
  });

  it('has a platform each side of every line, and buffers at the end of each', () => {
    expect(platformsOf(worldOf(city), hall.id)).toHaveLength(6);
    const s = buildScene(city, { pos: { x: hall.x, y: hall.y } } as never, 150);
    expect(s.platforms!.filter((f) => f.name === hall.station!.name)).toHaveLength(6);
    expect(s.buffers).toHaveLength(3);
    for (const b of s.buffers!) expect(dist(b.at, hall)).toBeLessThan(50);
  });

  it('has trains as often as before, stopping beside the platforms and never touching', () => {
    const all = trainServices(city), here = all.filter((v) => [v.pts[0], v.pts[v.pts.length - 1]].some((p) => dist(p, hall) < 60));
    expect(all.length).toBe(trainServices(made).length);
    expect(here.length).toBeGreaterThanOrEqual(14);
    for (const v of all) expect(v.every).toBe(450);
    for (const v of here) {
      const stop = dist(v.pts[0], hall) < 60 ? v.stops[0] : v.stops[v.stops.length - 1], p = placeOn(v, stop.s).at;
      expect(Math.abs((p.x - hall.x) * hall.hall!.along.x + (p.y - hall.y) * hall.hall!.along.y)).toBeLessThan(3);
      v.track!.forEach((t, i) => { if (!t) expect(dist(v.pts[i], v.pts[i + 1])).toBeLessThan(0.01); });
    }
    for (let t = 0; t < 450; t += 2) {
      const on = here.flatMap((v) => runningOn(v, t).map((r) => placeOn(v, r.s))).filter((p) => dist(p.at, hall) < 600).map(({ at, dir }) => ({ x: at.x + dir.y * RAIL_TRACK, y: at.y - dir.x * RAIL_TRACK, dir }));
      on.forEach((a, i) => on.slice(0, i).forEach((b) => expect(dist(a, b)).toBeGreaterThan(3.3)));
    }
  });

  it('keeps every parked car where it was', () => {
    const near = made.streets.filter((s) => s.line.some((p) => dist(p, hall) < 800));
    expect(near.flatMap((s) => carsOn(made, s)).length).toBeGreaterThan(20);
    for (const s of near) expect(carsOn(city, s)).toEqual(carsOn(made, s));
  }, 60_000);

  it('leads journeys by the new tracks, and leaves others alone', () => {
    const r = made.transit!.routes.find((q) => q.id === 'L1')!, n = city.transit!.routes.find((q) => q.id === 'L1')!;
    expect(dist(n.track[0], hall)).toBeLessThan(60);
    expect(n.track[n.track.length - 1]).toEqual(r.track[r.track.length - 1]);
    expect(n.minutes).toEqual(r.minutes);
    expect(Math.abs(polylineLength(n.track) - polylineLength(r.track))).toBeLessThan(200);
    const back = relayPath([...r.track].reverse(), laid.swaps);
    expect(back).toEqual([...n.track].reverse());
    const some = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
    expect(relayPath([...some], laid.swaps)).toEqual(some);
  });
});
