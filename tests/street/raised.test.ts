import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { overNameMeshes } from '../../src/map/overnames3d';
import { makeKit } from '../../src/map/textures';
import type { City, RailNode } from '../../src/model/types';
import { bedAt, riseAt } from '../../src/street/cuttings';
import { uncut } from '../../src/street/ground';
import { platformsOf } from '../../src/street/platforms';
import { OVERNAME, arrowTo } from '../../src/street/overnames';
import { decksBy, overhead } from '../../src/street/raised';
import { entranceOf, hallGate, hallPoint, halfWide, inHall, stairAt } from '../../src/street/hall';
import { ridersNear } from '../../src/street/riders';
import { crossing, levelWith } from '../../src/street/walkers';
import type { Walker } from '../../src/street/walkers';
import { stepsFrom, viewpointAt } from '../../src/street/walk';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import type { World } from '../../src/street/greenery';

describe('a station raised over the streets', () => {
  let made: City, city: City, w: World, finfield: RailNode;
  beforeAll(() => {
    made = generateCity(1, { size: 15000 });
    const laid = relay(made);
    city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
    w = worldOf(city);
    finfield = city.rail.nodes.find((n) => n.station?.name === 'Finfield Central')!;
  }, 60_000);

  it('has all its platforms side by side at one height', () => {
    const { along, lanes, up } = finfield.hall!, all = platformsOf(w, finfield.id);
    expect(lanes.length).toBe(3);
    expect(all.length).toBe(6);
    for (const f of all) {
      const a = f.pts[0], b = f.pts[f.pts.length - 1], l = dist(a, b);
      expect(Math.abs(((b.x - a.x) * along.x + (b.y - a.y) * along.y) / l)).toBeCloseTo(1, 6);
      expect(f.z.every((z) => z === up!.z)).toBe(true);
    }
  });

  it('lets every street go under its lines, or has them on the ground', () => {
    for (const r of finfield.hall!.up!.rises) {
      const e = city.rail.edges.find((x) => x.id === r.edge)!, long = polylineLength(e.pts);
      expect(e.bridge || e.tunnel).toBe(false);
      let last: number | null = null;
      for (let s = 0; s <= long; s += 2) {
        const p = pointAtChainage(e.pts, s).pt, up = riseAt(city, e, s), z = bedAt(city, e, s) + up;
        // it never jumps
        if (last !== null) expect(Math.abs(z - last)).toBeLessThan(0.5);
        last = z;
        if (up <= 0) continue;
        expect(r.at + r.dir * s).toBeLessThan(r.flat + r.long);
        for (const o of city.roads.edges) if (o.cls !== 'footpath' && projectToPolyline(o.pts, p).dist < o.width / 2 + 2) expect(z - uncut(city, p)).toBeGreaterThan(6.8);
      }
    }
  });

  it('stands on walls that no street runs into, and has no bridge left over nothing', () => {
    const [deck] = decksBy(w, finfield, 0);
    expect(deck.walls.length).toBeGreaterThan(8);
    for (const wall of deck.walls) wall.pts.forEach((p, i) => {
      expect(wall.top[i]).toBeGreaterThan(wall.foot[i]);
      for (const o of w.roads.query({ minX: p.x - 1, minY: p.y - 1, maxX: p.x + 1, maxY: p.y + 1 })) if (o.cls !== 'footpath' && !o.within) expect(projectToPolyline(o.pts, p).dist).toBeGreaterThan(o.width / 2);
    });
    // the street that runs under the platforms
    const street = made.roads.edges.find((e) => e.bridge && e.pts.some((p) => overhead(w, p) !== null))!;
    expect(city.roads.edges.find((e) => e.id === street.id)!.bridge).toBe(false);
    // the bridges elsewhere are as they were
    const other = made.roads.edges.filter((e) => e.bridge && dist(e.pts[0], finfield) > 1000);
    for (const e of other) expect(city.roads.edges.find((x) => x.id === e.id)!.bridge).toBe(true);
  });

  it('is drawn with its tracks on the deck and nothing tall under it', () => {
    const scene = buildScene(city, { pos: { x: finfield.x + 40, y: finfield.y } } as never), z = finfield.hall!.up!.z;
    expect(scene.decks!.length).toBe(1);
    const near = scene.lines.filter((l) => l.kind === 'rail').flatMap((l) => l.pts.flatMap((p, i) => (dist(p, finfield) < 40 ? [l.z[i]] : [])));
    expect(near.length).toBeGreaterThan(5);
    for (const h of near) expect(h).toBeCloseTo(z, 6);
    for (const b of scene.buffers!.filter((q) => dist(q.at, finfield) < 80)) expect(b.z).toBe(z);
    for (const l of [...scene.lamps.map((q) => q.at), ...scene.trees.map((q) => q.at), ...scene.spans!.flatMap((q) => q.poles.map((p) => p.at))]) expect(overhead(w, l)).toBeNull();
    const streets = scene.lines.filter((l) => l.kind === 'tram').flatMap((l) => l.pts.flatMap((p, i) => { const o = overhead(w, p); return o === null ? [] : [o - l.z[i]]; }));
    expect(streets.length).toBeGreaterThan(3);
    for (const room of streets) expect(room).toBeGreaterThan(5.6);
  });

  it('has an entrance at the street, clear of everything, with stairs no steeper than others', () => {
    const e = entranceOf(city, finfield), { side, up, lanes } = finfield.hall!, wall = halfWide(lanes.length) + 0.7;
    expect(e.far).toBe(up!.far);
    expect(e.rise).toBeLessThanOrEqual(0.17);
    expect(e.floor + e.steps * e.rise).toBeCloseTo(up!.z + 1.05, 6);
    expect(Math.abs(e.floor - uncut(city, hallGate(finfield)))).toBeLessThan(0.7);
    for (let x = -e.half; x <= e.far; x += 1) for (let o = 0.1; o <= e.deep; o += 0.5) {
      const p = hallPoint(finfield, e.end * x, side * (wall + o)), b = { minX: p.x - 20, minY: p.y - 20, maxX: p.x + 20, maxY: p.y + 20 };
      expect(inHall(finfield, p, 0.01)).toBe(true);
      expect(stairAt(e, x)).toBeGreaterThan(uncut(city, p));
      for (const r of w.roads.query(b)) if (!r.within && !r.meets) expect(projectToPolyline(r.pts, p).dist).toBeGreaterThan(r.cls === 'footpath' ? r.width / 2 : w.reach(r));
      for (const q of w.plots.query(b)) if (q.type !== 'gap_site') expect(pointInPolygon(p, q.footprint)).toBe(false);
    }
  });

  it('can be walked up to from the street, to every platform', () => {
    const inside = new Set(city.roads.edges.filter((r) => r.within?.name === 'Finfield Central').map((r) => r.id)), path = city.roads.edges.find((r) => r.meets && dist(r.pts[r.pts.length - 1], hallGate(finfield)) < 0.01)!;
    const seen = new Set<string>(), been = new Set<number>(), next = [viewpointAt(city, path.pts[0], 5)!];
    let top = -Infinity;
    while (next.length) {
      const v = next.pop()!;
      for (const { to } of stepsFrom(city, v)) {
        const key = `${to.edgeId}:${to.s.toFixed(1)}`;
        if (seen.has(key) || dist(to.pos, finfield) > 90) continue;
        seen.add(key); been.add(to.edgeId); next.push(to);
        // no step is a leap
        expect(Math.abs(to.z - v.z)).toBeLessThan(7);
        if (inside.has(to.edgeId)) top = Math.max(top, to.z);
      }
    }
    for (const id of inside) expect(been.has(id)).toBe(true);
    expect(top).toBeCloseTo(finfield.hall!.up!.z + 1.05 + 1.7, 6);
  });

  it('has people on its stairs, who keep to the left, and beside every track', () => {
    const { along, side, lanes } = finfield.hall!, e = entranceOf(city, finfield), wall = halfWide(lanes.length) + 0.7, seen = new Map<string, Walker>();
    for (let t = 5000; t < 5900; t += 90) for (const x of ridersNear(w, finfield, 60, { t, minute: 1038, runs: false })) seen.set(x.id, x);
    expect(seen.size).toBeGreaterThan(100);
    const used = new Set<number>(), all = platformsOf(w, finfield.id);
    let climbed = 0;
    for (const { id, way: { pts, level = [], from } } of seen.values()) {
      // those who go by tram pass it by
      if (id.startsWith('T')) continue;
      const board = from ? pts[pts.length - 1] : pts[0];
      used.add(all.findIndex((f) => { const q = projectToPolyline(f.pts, board), { pt, dir } = pointAtChainage(f.pts, q.s); return q.dist < 2.2 && ((board.y - pt.y) * dir.x - (board.x - pt.x) * dir.y) * f.side > 0; }));
      for (let i = 1; i < pts.length; i++) {
        if (level[i] == null || level[i - 1] == null) continue;
        const [a, b] = [i - 1, i].map((k) => { const dx = pts[k].x - finfield.x, dy = pts[k].y - finfield.y; return { x: (dx * along.x + dy * along.y) * e.end, y: (dy * along.x - dx * along.y) * side - wall }; });
        if (Math.abs(level[i]! - level[i - 1]!) < 1) continue;
        // up or down by the stairs and no other way
        climbed++;
        for (const [q, k] of [[a, i - 1], [b, i]] as const) {
          expect(q.x).toBeGreaterThan(e.from - 0.01); expect(q.x).toBeLessThan(e.top + 0.01);
          expect(level[k]!).toBeCloseTo(stairAt(e, q.x), 6);
        }
        const mid = e.deep / 2 - 0.25, up = b.x > a.x;
        expect(Math.sign(a.y - mid)).toBe((up ? -1 : 1) * e.end * side);
      }
    }
    expect(climbed).toBeGreaterThan(100);
    // beside each pair of tracks: some lines use only one side of theirs
    expect([...new Set([...used].map((k) => k >> 1))].sort()).toEqual([0, 1, 2]);
  });

  it('is not in the way of whoever walks along the street under it', () => {
    const over = finfield.hall!.up!.rises.map((r) => city.rail.edges.find((e) => e.id === r.edge)!), streets = city.roads.edges.filter((r) => r.cls !== 'footpath' && !r.bridge);
    const crossed = streets.flatMap((r) => over.filter((e) => crossing(r.pts, e.pts)).map((e) => ({ r, e })));
    expect(crossed.length).toBeGreaterThan(0);
    const near = crossed.filter(({ r, e }) => !levelWith(w, r.pts, e));
    expect(near.length).toBeGreaterThan(0);
  });

  it('has its name over each street under it, both ways, with an arrow to the entrance', () => {
    const names = decksBy(w, finfield, 1).flatMap((d) => d.names), gate = hallGate(finfield), kit = makeKit(THREE), hold = kit.hold();
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(names.some((a) => names.some((b) => a.out.x * b.out.x + a.out.y * b.out.y < -0.7))).toBe(true);
    for (const q of names) {
      expect(q.name).toBe(finfield.station!.name);
      expect(q.out.x * q.out.x + q.out.y * q.out.y).toBeCloseTo(1, 9);
      expect(q.z + OVERNAME.foot - uncut(city, q.at)).toBeGreaterThan(4);
      // in the open, on the edge of the deck
      expect(overhead(w, { x: q.at.x + q.out.x * 0.7, y: q.at.y + q.out.y * 0.7 })).toBeNull();
      expect(overhead(w, { x: q.at.x - q.out.x * 0.8, y: q.at.y - q.out.y * 0.8 })).not.toBeNull();
      expect(city.roads.edges.some((e) => !e.within && projectToPolyline(e.pts, q.at).dist < 6)).toBe(true);
      const right = { x: q.out.y, y: -q.out.x }, to = { x: gate.x - q.at.x, y: gate.y - q.at.y }, r = to.x * right.x + to.y * right.y;
      const parts = overNameMeshes(THREE, kit, hold, { ...buildScene(city, { pos: q.at }, 20), decks: [{ ...decksBy(w, finfield, 1)[0], names: [q] }] });
      expect(parts.map((o) => o.userData.part).sort()).toEqual(['board', 'white', 'words']);
      const words = parts.find((o) => o.userData.part === 'words')!;
      words.updateMatrixWorld();
      // it faces the street, upright, and is read from there
      const way = new THREE.Vector3(0, 0, 1).transformDirection(words.matrixWorld), across = new THREE.Vector3(1, 0, 0).transformDirection(words.matrixWorld);
      expect(way.x * q.out.x + way.z * q.out.y).toBeGreaterThan(0.99);
      expect(across.x * right.x + across.z * right.y).toBeGreaterThan(0.99);
      for (const o of parts.filter((x) => x !== words)) { const p = o.geometry.getAttribute('position'); for (let i = 0; i < p.count; i++) expect(dist({ x: p.getX(i), y: p.getZ(i) }, q.at)).toBeLessThan(OVERNAME.long / 2 + 0.2); }
      if (q.arrow) expect(Math.sign(r)).toBe(Math.sign(q.arrow));
      else expect(Math.abs(r)).toBeLessThan(dist(gate, q.at) * 0.4);
    }
  });

  it('points to what is ahead, beside and behind', () => {
    const at = { x: 0, y: 0 }, south = { x: 0, y: 1 }; // read by who looks north
    expect([[0, -9], [9, -9], [9, 0], [9, 9], [-9, -9], [-9, 0], [-9, 9]].map(([x, y]) => arrowTo(at, south, { x, y }))).toEqual([0, 1, 2, 2, -1, -2, -2]);
  });
});
