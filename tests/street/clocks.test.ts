import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { handsAt, makeClocks, timeText } from '../../src/map/clocks3d';
import { makeKit } from '../../src/map/textures';
import type { City, RailNode } from '../../src/model/types';
import { dueIn, nextCalls } from '../../src/street/calls';
import { clocksOf } from '../../src/street/clocks';
import type { PlacedClock } from '../../src/street/clocks';
import { emptiesOn } from '../../src/street/empties';
import { furnitureOf } from '../../src/street/furniture';
import { spansOf } from '../../src/street/poles';
import { platformsOf } from '../../src/street/platforms';
import { buildScene, worldOf } from '../../src/street/scene';
import { middle, runningOn, trainServices } from '../../src/street/services';
import { relay, relayTransit } from '../../src/street/termini';

let city: City, hall: RailNode, all: PlacedClock[];
beforeAll(() => {
  const made = generateCity(1211232, { size: 15000 }), laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
  hall = city.rail.nodes.find((n) => n.hall)!;
  all = city.roads.edges.flatMap((e) => clocksOf(worldOf(city), e));
}, 120_000);

describe('the boards in the stations', () => {
  it('list the trains that do leave and come in, at the time and the platform that they do', () => {
    const w = worldOf(city), services = trainServices(city), t = 777, small = city.rail.nodes.filter((n) => n.station && !n.station.underground && !n.hall && platformsOf(w, n.id).length === 2).slice(0, 3);
    expect(small).toHaveLength(3);
    for (const node of [hall, ...small]) for (const way of ['from', 'to'] as const) {
      const calls = nextCalls(city, node.id, way, t, 6);
      expect(calls).toHaveLength(6);
      calls.forEach((c, k) => { expect(c.due).toBeGreaterThanOrEqual(k ? calls[k - 1].due : 0); expect(c.place).not.toMatch(/ Station$/); });
      for (const c of calls) {
        const f = platformsOf(w, node.id).find((p) => p.number === c.platform)!;
        expect(f.node).toBe(node.id);
        // just before it leaves, or after it has come in, one of that line stands there; three seconds the other side of it, it moves
        const line = services.filter((v) => v.route.colour === c.colour), stands = (at: number) => [...line.flatMap((v) => runningOn(v, at)), ...emptiesOn(city, at)].filter((r) => r.service.route.colour === c.colour && projectToPolyline(f.pts, middle(r).at).dist < 2.5 && dist(middle(r).at, f.pts[Math.floor(f.pts.length / 2)]) < 25);
        const still = t + c.due + (way === 'from' ? -0.5 : 0.5), here = stands(still);
        expect(here.length, `${node.station!.name} ${way} ${c.place} ${c.platform}`).toBeGreaterThan(0);
        const moved = t + c.due + (way === 'from' ? 6 : -6), then = stands(moved);
        expect(then.some((r) => here.some((q) => dist(middle(q).at, middle(r).at) < 0.5))).toBe(false);
      }
    }
    const h = nextCalls(city, hall.id, 'from', t, 14);
    expect(new Set(h.map((c) => c.platform))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(nextCalls(city, hall.id, 'from', t, 3, 2).every((c) => c.platform === 2)).toBe(true);
    // each of the seven lines has a train every 7.5 minutes
    expect(new Set(h.slice(0, 7).map((c) => c.colour)).size).toBe(7);
    h.slice(0, 7).forEach((c, k) => { expect(h[k + 7].colour).toBe(c.colour); expect(h[k + 7].due).toBeCloseTo(c.due + 450, 6); });
  });

  it('say how long in whole minutes', () => {
    expect([0, 29, 30, 89, 90, 450].map(dueIn)).toEqual(['Due', 'Due', '1 min', '1 min', '2 min', '8 min']);
  });
});

describe('the clocks', () => {
  it('stand by the shops, clear of all else on the pavement, and are the same however they are asked for', () => {
    expect(all.length).toBeGreaterThan(50);
    expect(all.length).toBeLessThanOrEqual(city.shopping.length + 6);
    const w = worldOf(city), streets = new Set(city.shopping.flatMap((a) => a.streetIds));
    for (const c of all) {
      const e = city.roads.edges.find((x) => x.id === c.edge)!, pr = projectToPolyline(e.pts, c.at);
      expect(streets.has(e.streetId!)).toBe(true);
      expect(pr.dist).toBeGreaterThan(e.width / 2 + 0.3);
      expect(pr.dist).toBeLessThan(e.width / 2 + 0.7);
      expect(pr.s).toBeGreaterThan(4);
      expect(pr.s).toBeLessThan(polylineLength(e.pts) - 4);
      const { lamps, bins } = furnitureOf(w, e);
      for (const o of [...lamps, ...bins]) expect(dist(o.at, c.at)).toBeGreaterThanOrEqual(1.5);
      expect(Math.hypot(c.facing.x, c.facing.y)).toBeCloseTo(1, 9);
    }
    const s = buildScene(city, { pos: all[0].at } as never, 150);
    expect(s.clocks!.some((c) => dist(c.at, all[0].at) < 1e-9)).toBe(true);
  });

  it('and the tram poles stand where they should though they were asked for before the timetable came', () => {
    const early: City = { ...city, transit: null }, some = all.slice(0, 12).map((c) => city.roads.edges.find((e) => e.id === c.edge)!), tram = city.roads.edges.filter((e) => spansOf(worldOf(city), e).length).slice(0, 5);
    for (const e of [...some, ...tram]) { clocksOf(worldOf(early), e); spansOf(worldOf(early), e); }
    early.transit = city.transit;
    expect(tram).toHaveLength(5);
    for (const e of some) expect(clocksOf(worldOf(early), e)).toEqual(clocksOf(worldOf(city), e));
    for (const e of tram) expect(spansOf(worldOf(early), e)).toEqual(spansOf(worldOf(city), e));
  });

  it('show the time on every face, and it reads the right way round', () => {
    expect(timeText(9 * 60 + 5)).toBe('09:05');
    expect(handsAt(15 * 60)).toEqual({ hour: Math.PI / 2, minute: 0 });
    const kit = makeKit(THREE), clocks = makeClocks(THREE, kit, city);
    clocks.street(buildScene(city, { pos: all[0].at } as never, 150));
    expect(clocks.any()).toBe(true);
    expect(clocks.tell(15 * 60 + 10, 0)).toBe(true);
    expect(clocks.tell(15 * 60 + 10, 0)).toBe(false);
    expect(clocks.tell(15 * 60, 0)).toBe(true);
    const faces = clocks.all.children.filter((g) => g.userData.where === 'street');
    expect(faces.length).toBeGreaterThanOrEqual(2);
    clocks.all.updateMatrixWorld(true);
    for (const g of faces) {
      const [, hour, minute] = g.children, up = new THREE.Vector3(0, 1, 0), c = new THREE.Vector3().setFromMatrixPosition(g.matrixWorld);
      const tip = (o: THREE.Object3D) => o.localToWorld(up.clone()).sub(c), out = g.localToWorld(new THREE.Vector3(1, 0, 0)).sub(c);
      // three o'clock: the long hand up, the short one to the right of whoever looks at the face
      expect(tip(minute).y).toBeGreaterThan(0.4);
      expect(tip(hour).normalize().dot(up.clone().cross(out.normalize()))).toBeCloseTo(1, 5);
    }
    clocks.dispose();
    kit.dispose();
  });

  it('are in a big station, with its boards; what they say follows the trains', () => {
    const kit = makeKit(THREE), clocks = makeClocks(THREE, kit, city), scene = buildScene(city, { pos: hall } as never, 150);
    clocks.street(scene);
    clocks.tell(600, 100);
    const where = clocks.all.children.map((g) => g.userData.where).filter((x) => x === 'front' || x === 'hall');
    expect(where.sort()).toEqual(['front', 'hall', 'hall']);
    const boards = clocks.all.children.filter((o) => o.userData.kind === 'train_board');
    const count = (title: string) => boards.filter((b) => b.userData.title === title).length;
    expect([count('Departures'), count('Arrivals'), count('Platform 1'), count('Platform 6')]).toEqual([2, 2, 2, 2]);
    const says = () => boards.find((b) => b.userData.title === 'Departures')!.userData.text as string, was = says();
    expect(was.split('\n')).toHaveLength(7);
    expect(was).toMatch(/^10:00\n.* \d (Due|\d+ min)/);
    expect(clocks.tell(600, 100)).toBe(false);
    expect(clocks.tell(600, 160)).toBe(true);
    expect(says()).not.toBe(was);
    // walking on does not pile them up
    const held = kit.counts().held;
    for (let k = 0; k < 3; k++) clocks.street(scene);
    expect(clocks.all.children.filter((o) => o.userData.kind === 'train_board')).toHaveLength(boards.length);
    expect(kit.counts().held).toBe(held);
    for (const o of clocks.all.children) o.traverse((m) => { const g = (m as THREE.Mesh).geometry; if (g) for (const v of g.getAttribute('position').array) expect(Number.isFinite(v)).toBe(true); });
    clocks.dispose();
    kit.dispose();
  });
});
