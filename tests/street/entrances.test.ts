import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, GEdge, RailNode } from '../../src/model/types';
import { inHall } from '../../src/street/hall';
import { carsOn } from '../../src/street/cars';
import { buildScene } from '../../src/street/scene';
import { relay, relayTransit, wayIn } from '../../src/street/termini';
import type { Viewpoint } from '../../src/street/types';
import { stepsFrom, viewpointAt } from '../../src/street/walk';

let made: City, city: City, hall: RailNode, path: GEdge, street: GEdge;
beforeAll(() => {
  made = generateCity(137, { size: 15000 });
  const laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
  hall = city.rail.nodes.find((n) => n.hall)!;
  path = city.roads.edges.find((e) => e.meets)!;
  street = made.roads.edges.find((e) => e.id === path.meets!.edge)!;
}, 120_000);

describe('a big station without a path of its own', () => {
  it('has one laid from a street to its doors, over open ground', () => {
    expect(hall.station!.name).toBe('North Milnbank Central');
    expect(hall.hall!.lanes).toHaveLength(4);
    const [kerb, gate] = path.pts, mid = pointAtChainage(street.pts, path.meets!.s).pt;
    expect(gate).toEqual(hall.hall!.gate);
    expect(street.cls === 'local' || street.cls === 'main' || street.cls === 'lane').toBe(true);
    expect(dist(kerb, mid)).toBeLessThan(street.width / 2 + 2.6);
    expect(dist(kerb, mid)).toBeGreaterThan(street.width / 2);
    expect(dist(kerb, gate)).toBeLessThan(120);
    for (let k = 0; k <= 20; k++) {
      const p: Vec2 = { x: kerb.x + ((gate.x - kerb.x) * k) / 20, y: kerb.y + ((gate.y - kerb.y) * k) / 20 };
      expect(made.plots.filter((q) => q.type !== 'gap_site' && pointInPolygon(p, q.footprint))).toEqual([]);
      for (const e of city.rail.edges) if (!e.tunnel) expect(projectToPolyline(e.pts, p).dist).toBeGreaterThan(5);
    }
    // the paths there were keep clear of the building
    for (const e of made.roads.edges) if (e.cls === 'footpath') for (const p of e.pts) expect(inHall(hall, p, 0)).toBe(false);
  });

  it('is walked into from the street, and out onto it both ways', () => {
    const start = viewpointAt(city, pointAtChainage(street.pts, path.meets!.s).pt, 5)!, key = (v: Viewpoint): string => `${v.edgeId}|${Math.round(v.s * 2)}|${v.heading.toFixed(1)}`;
    expect(start.edgeId).toBe(street.id);
    const seen = new Map<string, Viewpoint>([[key(start), start]]), todo = [start];
    while (todo.length && seen.size < 6000) for (const { to } of stepsFrom(city, todo.pop()!)) if (dist(to.pos, hall) < 120 && !seen.has(key(to))) { seen.set(key(to), to); todo.push(to); }
    const within = new Set(city.roads.edges.filter((e) => e.within && e.to === undefined).map((e) => e.id));
    expect(new Set([...seen.values()].filter((v) => within.has(v.edgeId)).map((v) => v.edgeId)).size).toBe(within.size);
    const out = stepsFrom(city, { ...viewpointAt(city, path.pts[0], 1)!, edgeId: path.id, s: 1 }).filter((x) => x.to.edgeId === street.id);
    expect(out).toHaveLength(2);
    expect((out[0].to.s - path.meets!.s) * (out[1].to.s - path.meets!.s)).toBeLessThan(0);
    // passing by, the path is one of the ways on offer, once
    const by = stepsFrom(city, { ...start, s: path.meets!.s - 4 });
    expect(by.filter((x) => x.to.edgeId === path.id)).toHaveLength(1);
    expect(by.length).toBe(3);
  });

  it('is where walks on the map end, by the streets', () => {
    const was = made.rail.nodes.find((n) => n.id === hall.id)!, t = made.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === was.id)!, at = made.roads.nodes.find((n) => n.id === t.roadNode)!;
    const { way } = hall.hall!, end = { x: hall.x, y: hall.y };
    expect(dist(way[0], at)).toBeLessThan(0.01);
    expect(way[way.length - 1]).toEqual(hall.hall!.gate);
    for (const p of way.slice(0, -2)) expect(Math.min(...made.roads.edges.map((e) => projectToPolyline(e.pts, p).dist))).toBeLessThan(0.01);
    expect(polylineLength(way)).toBeLessThan(400);
    const walk = [{ x: at.x + 50, y: at.y }, { x: at.x, y: at.y }];
    expect(wayIn(walk, end, city.rail)).toEqual([...walk, ...way.slice(1), end]);
    // one that came up the old path from the street does not go back down it
    expect(wayIn([{ x: 1, y: 1 }, way[1], way[0]], end, city.rail)).toEqual([{ x: 1, y: 1 }, ...way.slice(1), end]);
  });

  it('leaves the streets, and the cars parked in them, as they were', () => {
    const streets = (c: City): GEdge[] => c.roads.edges.filter((e) => e.cls !== 'footpath');
    expect(streets(city)).toEqual(streets(made));
    const by = made.streets.filter((x) => x.line.some((p) => dist(p, hall) < 800));
    expect(by.some((x) => x.id === street.streetId)).toBe(true);
    for (const x of by) expect(carsOn(city, x)).toEqual(carsOn(made, x));
    const s = buildScene(city, { pos: path.pts[0] }, 120);
    expect(s.halls).toHaveLength(1);
    for (const t of [...s.trees, ...s.lamps, ...s.bins]) expect(projectToPolyline(path.pts, t.at).dist).toBeGreaterThan(1);
  });
});
