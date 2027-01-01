import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City } from '../../src/model/types';
import { CAR_SIZE, furnitureOf } from '../../src/street/furniture';
import { worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import { along, busy, doorstepsOf, lasts, progress, walkersNear } from '../../src/street/walkers';
import type { Walker } from '../../src/street/walkers';

let city: City, spots: Vec2[], out: Walker[];
const T = 5000, R = 90, NOON = 780;
const at1 = (t: number, minute = NOON) => ({ t, minute, runs: false });
const box = (p: Vec2, r: number) => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
beforeAll(() => {
  const made = generateCity(433, { size: 15000 }), laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
  const of = (type: string): Vec2 => { const l = city.plots.filter((p) => p.type === type); return l[Math.floor(l.length / 2)].footprint[0]; };
  spots = [city.centre, of('tenement'), of('terrace'), of('shop_with_flats')];
  out = spots.flatMap((p) => walkersNear(worldOf(city), p, R, at1(T)));
}, 120_000);

describe('people walking', () => {
  it('come out of one door and go in at another', () => {
    expect(out.length).toBeGreaterThan(100);
    for (const p of out) {
      const { way, start } = p;
      expect(way.pts[0]).toBe(way.from!.at);
      expect(way.pts[way.pts.length - 1]).toBe(way.to!.at);
      expect(way.from!.id).not.toBe(way.to!.id);
      if (!p.id.startsWith('park')) expect(way.length).toBeLessThanOrEqual(210);
      expect(start).toBeLessThanOrEqual(T);
      expect(start + lasts(p)).toBeGreaterThan(T);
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
    const w = worldOf(city), at = spots[0], here = (from: Vec2, t: number): string[] => walkersNear(w, from, R, at1(t)).filter((x) => dist(along(x.way, progress(x, t).s).at, at) < 50).map((x) => x.id);
    expect(here(at, T).length).toBeGreaterThan(2);
    expect(here({ x: at.x + 30, y: at.y - 20 }, T)).toEqual(here(at, T));
    const again = walkersNear(worldOf({ ...city }), at, R, at1(T));
    expect(again.map((x) => [x.id, x.pace, x.way.length])).toEqual(walkersNear(w, at, R, at1(T)).map((x) => [x.id, x.pace, x.way.length]));
    const later = new Set(walkersNear(w, at, R, at1(T + 1)).map((x) => x.id));
    for (const x of walkersNear(w, at, R, at1(T))) expect(later.has(x.id)).toBe(T + 1 - x.start < lasts(x));
  });

  it('are many by day and few by night, and go into no shut shop', () => {
    const w = worldOf(city), n = (minute: number): Walker[] => walkersNear(w, city.centre, R, at1(T, minute));
    expect(n(NOON).length).toBeGreaterThan(300);
    expect(n(180).length).toBeLessThan(n(NOON).length / 15);
    for (const x of n(1200)) expect(['office', 'shop', 'shopping_centre']).not.toContain(x.way.to!.type);
    for (const kind of ['home', 'shop', 'office', 'park'] as const) for (let m = 0; m < 1440; m += 10) { expect(busy(kind, m)).toBeGreaterThanOrEqual(0); expect(busy(kind, m)).toBeLessThanOrEqual(1); }
    expect(busy('home', 480)).toBe(1);
    expect(busy('home', 1440)).toBe(busy('home', 0));
  });

  it('are the same as the day goes on, however the time is told', () => {
    const w = worldOf(city), ids = (t: number): string[] => walkersNear(w, city.centre, R, { t, minute: 500 + t / 60, runs: true }).filter((x) => x.start < T - 20 && x.start + lasts(x) > T + 20).map((x) => x.id);
    expect(ids(T).length).toBeGreaterThan(50);
    expect(ids(T + 15)).toEqual(ids(T));
  });

  it('stop at shop windows, facing them, and go on', () => {
    const w = worldOf(city), stop = out.filter((x) => x.way.stops.some((s) => !s.seat));
    expect(stop.length).toBeGreaterThan(20);
    for (const { way } of stop) for (const { at, facing } of way.stops) {
      const p = along(way, at).at, look = { x: p.x + facing.x * 2.5, y: p.y + facing.y * 2.5 };
      expect([...w.plots.query(box(look, 0))].some((q) => pointInPolygon(look, q.footprint) && ['shop', 'shop_with_flats', 'shopping_centre'].includes(q.type))).toBe(true);
    }
    const x = stop[0], [s] = x.way.stops, when = x.start + s.at / x.pace;
    expect(progress(x, when + 1)).toMatchObject({ s: s.at, stop: s });
    expect(progress(x, when + s.secs + 2).s).toBeCloseTo(s.at + 2 * x.pace, 6);
  });

  it('walk through the parks and sit on their benches', () => {
    const w = worldOf(city), paths = city.roads.edges.filter((e) => e.cls === 'footpath' && furnitureOf(w, e).benches.length > 0);
    const seen = new Map<string, Walker>();
    for (let k = 0; k < paths.length; k += 3) for (const x of walkersNear(w, furnitureOf(w, paths[k]).benches[0].at, R, at1(T, 840))) if (x.id.startsWith('park')) seen.set(x.id, x);
    expect(seen.size).toBeGreaterThan(60);
    let sat = 0;
    for (const { way } of seen.values()) {
      expect(way.on.some((id) => city.roads.edges.find((e) => e.id === id)!.cls === 'footpath')).toBe(true);
      for (let i = 1; i < way.pts.length; i++) expect(way.at[i]).toBeGreaterThanOrEqual(way.at[i - 1]);
      for (const { at, seat, facing } of way.stops) if (seat) {
        sat++;
        expect(paths.some((e) => furnitureOf(w, e).benches.some((b) => dist(b.at, seat) < 0.5 && b.facing === facing))).toBe(true);
        expect(dist(along(way, at).at, seat)).toBeCloseTo(0.45, 6);
      }
    }
    expect(sat).toBeGreaterThan(10);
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
