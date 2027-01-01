import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { bedAt, riseAt } from '../../src/street/cuttings';
import { uncut } from '../../src/street/ground';
import { platformsOf } from '../../src/street/platforms';
import { decksBy, overhead } from '../../src/street/raised';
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
});
