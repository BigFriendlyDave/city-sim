import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { bedAt, riseAt } from '../../src/street/cuttings';
import { uncut } from '../../src/street/ground';
import { platformsOf } from '../../src/street/platforms';
import { decksBy, overhead } from '../../src/street/raised';
import { entranceOf, hallGate, hallPoint, halfWide, inHall, stairAt } from '../../src/street/hall';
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
});
