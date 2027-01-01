import * as THREE from 'three';
import { islandOf } from '../../src/street/islands';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { hashCity } from '../../src/core/hash';
import { generateCity } from '../../src/gen/city';
import { Camera } from '../../src/map/camera';
import { drawJourney, drawRoute } from '../../src/map/transit';
import { sceneToObject } from '../../src/map/street3d';
import type { City, RailNode } from '../../src/model/types';
import { carsOn } from '../../src/street/cars';
import { FRONT, ROOF, frontAt, halfWide, hallPoint, inHall } from '../../src/street/hall';
import { joins } from '../../src/map/tracks3d';
import { platformsOf } from '../../src/street/platforms';
import { RAIL_TRACK, buildScene, worldOf } from '../../src/street/scene';
import { emptiesOn } from '../../src/street/empties';
import { crossoversOf } from '../../src/street/crossovers';
import { besideAt, middle, placeOn, runningOn, trainServices } from '../../src/street/services';
import { madeAt, relay, relayJourney, relayPath, relayTransit, wayIn } from '../../src/street/termini';
import type { Relaid } from '../../src/street/termini';
import { EYE_HEIGHT, placeLabel, stepsFrom, viewpointAt } from '../../src/street/walk';
import type { Viewpoint } from '../../src/street/types';

// North Westerley Central, where lines from the west, the north and the east all end
let made: City, laid: Relaid, city: City, before: ReturnType<typeof hashCity>, hall: RailNode;
beforeAll(() => {
  made = generateCity(1211232, { size: 15000 });
  before = hashCity(made);
  laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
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
      expect(plots.filter((q) => pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist <= 3)).toEqual([]);
      expect(roads.filter((r) => projectToPolyline(r.pts, p).dist <= r.width / 2 + 3)).toEqual([]);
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
    // a line may be in two parts, whose trains go to one platform and the other of an island in turn
    for (const v of all) expect(all.filter((o) => o.route === v.route && o.way === v.way).reduce((n, o) => n + 1 / o.every, 0)).toBeCloseTo(1 / 450, 9);
    for (const v of here) {
      const stop = dist(v.pts[0], hall) < 60 ? v.stops[0] : v.stops[v.stops.length - 1], p = placeOn(v, stop.s).at;
      expect(Math.abs((p.x - hall.x) * hall.hall!.along.x + (p.y - hall.y) * hall.hall!.along.y)).toBeLessThan(3);
      v.track!.forEach((t, i) => { if (!t) expect(dist(v.pts[i], v.pts[i + 1])).toBeLessThan(0.01); });
    }
    for (let t = 0; t < 450; t += 2) {
      const on = here.flatMap((v) => runningOn(v, t).map(middle)).filter((p) => dist(p.at, hall) < 600).map((p) => p.at);
      on.forEach((a, i) => on.slice(0, i).forEach((b) => expect(dist(a, b)).toBeGreaterThan(3.3)));
    }
  });

  it('has trains that turn round in it: they stand, and go out again as the next ones, over a crossover', () => {
    const all = trainServices(city), here = (v: typeof all[number], k: number): boolean => dist(v.pts[k ? v.pts.length - 1 : 0], hall) < 60;
    const comes = all.filter((v) => here(v, 1)), goes = all.filter((v) => here(v, 0)), over = crossoversOf(worldOf(city)).filter((x) => x.node === hall.id);
    expect(over.map((x) => x.edge).sort()).toEqual(lanes().map((l) => l.edge).sort());
    expect(new Set(comes.map((v) => v.route)).size).toBe(7);
    // each goes back out as its own line, so it never changes colour
    for (const v of comes) { const w = goes.find((o) => o.route === v.route)!, period = 450, late = (((v.phase + v.ends!.till - w.phase) % period) + period) % period; expect(Math.min(late, period - late)).toBeLessThan(0.01); }
    for (const v of comes) { expect(v.ends!.till - v.stops[v.stops.length - 1].from).toBeGreaterThan(25); }
    for (const v of goes) expect(v.begins).toBeDefined();
    // and at the other end of their lines they turn round where there is an island platform, and nowhere else
    const ends = (v: typeof all[number]): boolean => { const id = (v.way > 0 ? v.route.stopIds[0] : v.route.stopIds[v.route.stopIds.length - 1]), n = city.rail.nodes.find((x) => `r${x.id}` === id)!; return !n.hall && !islandOf(worldOf(city), n); };
    for (const v of comes) expect(!v.begins).toBe(ends(v));
    // some need the other track, and are on it at the platform and on their own beyond the crossover
    const cross = [...comes.filter((v) => v.ends!.over).map((v) => ({ v, own: v.ends!.a, other: v.ends!.b })), ...goes.filter((v) => v.begins!.over).map((v) => ({ v, own: v.begins!.b, other: v.begins!.a }))];
    expect(cross.length).toBeGreaterThan(0);
    for (const { v, own, other } of cross) {
      expect(besideAt(v, own)).toBeCloseTo(RAIL_TRACK, 6);
      expect(besideAt(v, other)).toBeCloseTo(-RAIL_TRACK, 6);
      expect(inHall(hall, placeOn(v, own).at, -1) || inHall(hall, placeOn(v, other).at, -1)).toBe(false);
    }
    const at = (t: number): Map<string, Vec2> => new Map([...all.flatMap((v) => runningOn(v, t)), ...emptiesOn(city, t)].map((r) => { if (dist(middle(r).at, hall) < 400) expect(r.there).toBe(1); return [r.id, middle(r).at] as const; }).filter(([, p]) => dist(p, hall) < 400));
    let was = at(0), turned = 0;
    for (let t = 1; t <= 900; t++) {
      const now = at(t);
      for (const [id, p] of was) {
        if (now.has(id)) { expect(dist(p, now.get(id)!)).toBeLessThan(23); continue; }
        if (dist(p, hall) > 350) continue;
        // another stands where it stood
        expect([...now.entries()].some(([o, q]) => !was.has(o) && dist(p, q) < (o.includes('go') ? 0.6 : 0.01))).toBe(true);
        turned++;
      }
      expect([...now.values()].filter((p) => dist(p, hall) < 5 + halfWide(3)).length).toBeLessThanOrEqual(6);
      was = now;
    }
    expect(turned).toBeGreaterThanOrEqual(14);
  });

  it('has the rails, sleepers and wires of its crossovers', () => {
    const [x] = crossoversOf(worldOf(city)).filter((o) => o.node === hall.id), e = city.rail.edges.find((o) => o.id === x.edge)!, mid = pointAtChainage(e.pts, (x.from + x.to) / 2).pt;
    const s = buildScene(city, { pos: mid }, 120), line = s.lines.find((l) => l.route === `${x.edge}`)!;
    expect(line.cross).toEqual([[x.from, x.to]]);
    const two = joins(line);
    expect(two).toHaveLength(2);
    for (const j of two) {
      expect(projectToPolyline(e.pts, j.pts[0]).dist).toBeCloseTo(RAIL_TRACK, 1);
      expect(projectToPolyline(e.pts, j.pts[j.pts.length - 1]).dist).toBeCloseTo(RAIL_TRACK, 1);
      expect(Math.min(...j.pts.map((p) => dist(p, mid)))).toBeLessThan(0.7);
    }
    expect(joins({ ...line, cross: undefined })).toEqual([]);
  });

  it('keeps every parked car where it was', () => {
    const near = made.streets.filter((s) => s.line.some((p) => dist(p, hall) < 800));
    expect(near.flatMap((s) => carsOn(made, s)).length).toBeGreaterThan(20);
    for (const s of near) expect(carsOn(city, s)).toEqual(carsOn(made, s));
  }, 60_000);

  it('stands on open ground', () => {
    const near = (p: Vec2): boolean => dist(p, hall) < 200, m = hall.hall!.lanes.length;
    for (const q of made.plots) if (q.type !== 'gap_site') for (const p of q.footprint) if (near(p)) expect(inHall(hall, p, 0)).toBe(false);
    for (const x of [-ROOF, 0, ROOF]) for (const y of [-halfWide(m), 0, halfWide(m), hall.hall!.side * (frontAt(m) + FRONT.ramp)]) {
      const p = hallPoint(hall, x, y);
      for (const q of made.plots) if (q.type !== 'gap_site' && near(q.footprint[0])) expect(pointInPolygon(p, q.footprint)).toBe(false);
      for (const w of made.water) expect(pointInPolygon(p, w.polygon)).toBe(false);
    }
    const s = buildScene(city, { pos: hall } as never, 150);
    for (const t of s.trees) expect(inHall(hall, t.at, 2)).toBe(false);
    expect(s.halls).toHaveLength(1);
    expect(s.markers.some((k) => k.kind === 'station' && k.text === hall.station!.name)).toBe(false);
    expect(buildScene(made, { pos: hall } as never, 150).halls).toHaveLength(0);
  });

  it('is one arch over every platform, high enough for the trains, with its name on the front', () => {
    const s = buildScene(city, { pos: hall } as never, 150), root = sceneToObject(THREE, s), parts = root.children.filter((o) => o.userData.kind === 'hall') as THREE.Mesh[];
    expect(new Set(parts.map((m) => m.userData.part))).toEqual(new Set(['wall', 'stone', 'glass', 'lead', 'iron', 'floor', 'name']));
    expect(parts.filter((m) => m.userData.text === 'North Westerley Central')).toHaveLength(2);
    for (const m of parts) for (const v of m.geometry.getAttribute('position').array) expect(Number.isFinite(v)).toBe(true);
    const iron = parts.find((m) => m.userData.part === 'iron')!.geometry.getAttribute('position');
    let low = Infinity;
    for (let i = 0; i < iron.count; i++) low = Math.min(low, iron.getY(i));
    expect(low - Math.max(...s.lines.filter((l) => l.kind === 'rail').flatMap((l) => l.z.filter((_, i) => dist(l.pts[i], hall) < ROOF)))).toBeGreaterThan(5);
    // nothing solid in the middle doorway, or over the tracks
    const solid = parts.filter((m) => !['glass', 'name'].includes(m.userData.part as string));
    root.updateMatrixWorld(true);
    const clear = (a: Vec2, b: Vec2, z: number): number => { const d = new THREE.Vector3(b.x - a.x, 0, b.y - a.y), l = d.length(); return new THREE.Raycaster(new THREE.Vector3(a.x, z, a.y), d.normalize(), 0, l).intersectObjects(solid).length; };
    const h = s.halls![0], out = h.side * (frontAt(3) + 4);
    expect(clear(hallPoint(hall, 0.2, out), hallPoint(hall, 0.2, 0), h.floor + 1.7)).toBe(0);
    expect(clear(hallPoint(hall, 9.5, out), hallPoint(hall, 9.5, 0), h.floor + 1.7)).toBeGreaterThan(0);
    for (const y of [-12.9, 0, 12.9]) expect(clear(hallPoint(hall, -ROOF - 5, y), hallPoint(hall, ROOF + 5, y), h.floor + 1.5)).toBe(0);
  });

  it('is walked into from the street, up to every platform and back', () => {
    const start = viewpointAt(city, { x: 6623, y: 7885 }, 5)!, key = (v: Viewpoint): string => `${v.edgeId}|${Math.round(v.s * 2)}|${v.heading.toFixed(1)}`;
    const seen = new Map<string, Viewpoint>([[key(start), start]]), todo = [start];
    while (todo.length && seen.size < 6000) for (const { to } of stepsFrom(city, todo.pop()!)) if (dist(to.pos, hall) < 110 && !seen.has(key(to))) { seen.set(key(to), to); todo.push(to); }
    const inside = [...seen.values()].filter((v) => city.roads.edges[city.roads.edges.length - 1].id >= v.edgeId && city.roads.edges.find((e) => e.id === v.edgeId)!.within);
    const { along } = hall.hall!, across = (v: Viewpoint): number => (v.pos.y - hall.y) * along.x - (v.pos.x - hall.x) * along.y;
    for (const y of [-17.85, -6.45, 6.45, 17.85]) expect(inside.filter((v) => Math.abs(across(v) - y) < 0.1).length).toBeGreaterThan(5);
    const tops = platformsOf(worldOf(city), hall.id).flatMap((f) => f.z), low = Math.min(...tops) + 1.05, high = Math.max(...tops) + 1.05;
    for (const v of inside) {
      expect(placeLabel(city, v).street).toBe('North Westerley Central');
      if (Math.abs(across(v)) < halfWide(3)) { expect(v.z - EYE_HEIGHT).toBeGreaterThan(low - 0.05); expect(v.z - EYE_HEIGHT).toBeLessThan(high + 0.25); }
    }
  }, 30_000);

  it('adds paths without touching the streets', () => {
    const { nodes, edges } = city.roads, old = new Map(made.roads.edges.map((e) => [e.id, e])), kept = new Set(edges.map((e) => e.id));
    // all that changes is a path that led onto the tracks of a station below the street: cut short, or gone
    for (const e of edges) if (old.has(e.id) && e.to === undefined) expect(e).toEqual(old.get(e.id));
    for (const e of made.roads.edges) if (!kept.has(e.id) || edges.some((x) => x.id === e.id && x.to !== undefined)) expect(e.cls).toBe('footpath');
    expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
    const at = new Map(nodes.map((q) => [q.id, q]));
    for (const e of edges.filter((x) => !old.has(x.id) || x.to !== undefined)) {
      expect(e.cls).toBe('footpath');
      expect(dist(at.get(e.a)!, e.pts[0])).toBeLessThan(0.01);
      expect(dist(at.get(e.b)!, e.pts[e.pts.length - 1])).toBeLessThan(0.01);
      if (e.within) expect(e.within.level).toHaveLength(e.pts.length);
    }
  });

  it('is where it was to the planner, so that its journeys take as long as ever', () => {
    const was = made.rail.nodes.find((n) => n.id === hall.id)!, far = city.rail.nodes.find((n) => n.station && n.id !== hall.id)!;
    expect(madeAt({ x: hall.x, y: hall.y }, made, city.rail)).toEqual({ x: was.x, y: was.y });
    expect(madeAt({ x: far.x, y: far.y }, made, city.rail)).toEqual({ x: far.x, y: far.y });
    const walk = [{ x: 6623, y: 7887 }, { x: 6623, y: 7866 }], mid = { x: hall.x, y: hall.y };
    expect(wayIn(walk, mid, city.rail)).toEqual([...walk, hall.hall!.gate, mid]);
    expect(wayIn(walk, walk[1], city.rail)).toBe(walk);
  });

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

  it('draws its stop, and the way in from the street, where it is laid out', () => {
    const r = city.transit!.routes.find((q) => q.id === 'L1')!, dots: Vec2[] = [], lines: Vec2[][] = [];
    const ctx = {
      save() {}, restore() {}, closePath() {}, fill() {}, stroke() {}, setLineDash() {}, beginPath() { lines.push([]); },
      moveTo(x: number, y: number) { lines[lines.length - 1].push({ x, y }); }, lineTo(x: number, y: number) { lines[lines.length - 1].push({ x, y }); }, arc(x: number, y: number) { dots.push({ x, y }); },
    } as unknown as CanvasRenderingContext2D;
    const cam = { mpp: 1, toScreen: (x: number, y: number) => ({ x, y }) } as unknown as Camera;
    drawRoute(ctx, cam, r, city);
    expect(dots.some((p) => dist(p, hall) < 0.01)).toBe(true);
    lines.length = 0;
    const walk = [{ x: 6623, y: 7887 }, { x: 6623, y: 7866 }], ride = [...r.track];
    const j = relayJourney({ minutes: 9, legs: [{ kind: 'walk', path: walk, minutes: 1 }, { kind: 'ride', routeId: r.id, board: `r${hall.id}`, alight: r.stopIds.find((id) => id !== `r${hall.id}`)!, path: ride, minutes: 8 }] } as never, walk[0], ride[ride.length - 1], laid);
    expect((j.legs[0] as { path: Vec2[] }).path).toEqual([...walk, hall.hall!.gate, { x: hall.x, y: hall.y }]);
    drawJourney(ctx, cam, j, city);
    expect(lines).toContainEqual([{ x: hall.x, y: hall.y }, ride[0]]);
  });
});
