import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City } from '../../src/model/types';
import { CAR_SIZE, furnitureOf } from '../../src/street/furniture';
import { worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import { along, doorstepsOf, walkersNear } from '../../src/street/walkers';
import type { Walker } from '../../src/street/walkers';

let city: City, spots: Vec2[], out: Walker[];
const T = 5000, R = 90;
const box = (p: Vec2, r: number) => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
beforeAll(() => {
  const made = generateCity(433, { size: 15000 }), laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
  const of = (type: string): Vec2 => { const l = city.plots.filter((p) => p.type === type); return l[Math.floor(l.length / 2)].footprint[0]; };
  spots = [city.centre, of('tenement'), of('terrace'), of('shop_with_flats')];
  out = spots.flatMap((p) => walkersNear(worldOf(city), p, R, T));
}, 120_000);

describe('people walking', () => {
  it('come out of one door and go in at another', () => {
    expect(out.length).toBeGreaterThan(100);
    for (const { way, pace, start } of out) {
      expect(way.pts[0]).toBe(way.from.at);
      expect(way.pts[way.pts.length - 1]).toBe(way.to.at);
      expect(way.from.id).not.toBe(way.to.id);
      expect(way.length).toBeLessThanOrEqual(210);
      expect(start).toBeLessThanOrEqual(T);
      expect(start + way.length / pace).toBeGreaterThan(T);
    }
  });

  it('keep out of buildings, cars and lamps, and off the road but at its corners', () => {
    const w = worldOf(city), wrong = { building: 0, car: 0, lamp: 0, road: 0 };
    let n = 0;
    for (const { way } of out) for (let s = 0.4; s < way.length - 0.4; s += 1) {
      const p = along(way, s).at;
      n++;
      if ([...w.plots.query(box(p, 0))].some((q) => pointInPolygon(p, q.footprint))) wrong.building++;
      for (const e of w.roads.query(box(p, 10))) {
        if (e.cls === 'footpath' || e.cls === 'motorway') continue;
        const f = furnitureOf(w, e), on = projectToPolyline(e.pts, p);
        if (f.lamps.some((l) => dist(l.at, p) < 0.4)) wrong.lamp++;
        if (f.cars.some((c) => Math.abs((p.x - c.at.x) * c.along.x + (p.y - c.at.y) * c.along.y) < CAR_SIZE[c.shape].length / 2 + 0.2
          && Math.abs((p.x - c.at.x) * c.along.y - (p.y - c.at.y) * c.along.x) < CAR_SIZE[c.shape].width / 2 + 0.2)) wrong.car++;
        if (on.dist < e.width / 2 - 0.2 && on.s > 9 && on.s < polylineLength(e.pts) - 9) wrong.road++;
      }
    }
    expect(n).toBeGreaterThan(10_000);
    expect(wrong.car + wrong.lamp).toBe(0);
    expect(wrong.building / n).toBeLessThan(0.001);
    expect(wrong.road / n).toBeLessThan(0.001);
  });

  it('are the same people wherever they are looked at from, and go on as time does', () => {
    const w = worldOf(city), at = spots[0], here = (from: Vec2, t: number): string[] => walkersNear(w, from, R, t).filter((x) => dist(along(x.way, (t - x.start) * x.pace).at, at) < 50).map((x) => x.id);
    expect(here(at, T).length).toBeGreaterThan(2);
    expect(here({ x: at.x + 30, y: at.y - 20 }, T)).toEqual(here(at, T));
    const again = walkersNear(worldOf({ ...city }), at, R, T);
    expect(again.map((x) => [x.id, x.pace, x.way.length])).toEqual(walkersNear(w, at, R, T).map((x) => [x.id, x.pace, x.way.length]));
    const later = new Set(walkersNear(w, at, R, T + 1).map((x) => x.id));
    for (const x of walkersNear(w, at, R, T)) expect(later.has(x.id)).toBe((T + 1 - x.start) * x.pace < x.way.length);
  });

  it('use doors that face their road', () => {
    const w = worldOf(city);
    let n = 0;
    for (const e of w.roads.query(box(spots[2], 150))) for (const d of doorstepsOf(w, e)) {
      n++;
      expect(projectToPolyline(e.pts, d.at).s).toBeCloseTo(d.s, 6);
      expect(projectToPolyline(e.pts, { x: d.at.x + d.out.x, y: d.at.y + d.out.y }).dist).toBeLessThan(projectToPolyline(e.pts, d.at).dist);
    }
    expect(n).toBeGreaterThan(50);
  });
});
