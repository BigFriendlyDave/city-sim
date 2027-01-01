import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { heightAt } from '../../src/gen/terrain';
import { makeKit } from '../../src/map/textures';
import { makeTrams } from '../../src/map/trams3d';
import type { TramView } from '../../src/map/trams3d';
import type { City } from '../../src/model/types';
import { buildScene, worldOf } from '../../src/street/scene';
import { KIND, placeOn, runningOn, trainServices, tramServices } from '../../src/street/services';
import { platformsOf } from '../../src/street/platforms';
import type { Running } from '../../src/street/services';
import type { Scene } from '../../src/street/types';

let city: City;
beforeAll(() => { city = generateCity(1211232, { size: 15000 }); }, 120_000);
const DAY = 480;

describe('where the trams are', () => {
  it('run both ways on every route, on time, and never back up, leap or race', () => {
    const all = tramServices(city), trams = city.transit!.routes.filter((r) => r.mode === 'tram');
    expect(all).toHaveLength(trams.length * 2);
    for (const v of all) {
      // the ride from stop to stop takes the minutes that journeys give it
      const minutes = v.way > 0 ? v.route.minutes : [...v.route.minutes].reverse();
      v.stops.slice(1).forEach((s, i) => { expect(s.from - v.stops[i].from).toBeCloseTo(minutes[i] * 60, 6); expect(s.s).toBeGreaterThan(v.stops[i].s); });
      let last = new Map(runningOn(v, 0).map((r) => [r.id, r]));
      expect(last.size).toBeGreaterThan(2);
      for (let t = 1; t < DAY; t++) {
        const now = new Map(runningOn(v, t).map((r) => [r.id, r]));
        for (const [id, r] of now) {
          const was = last.get(id);
          if (was) { expect(r.s).toBeGreaterThanOrEqual(was.s - 1e-6); expect(r.s - was.s).toBeLessThan(12); } else expect(r.there).toBeLessThanOrEqual(0.5);
        }
        for (const [id, r] of last) if (!now.has(id)) expect(r.there).toBeLessThanOrEqual(0.5);
        last = now;
      }
    }
  });

  it('stand still at each stop, near it', () => {
    for (const v of tramServices(city)) v.stops.forEach((s, i) => {
      const id = v.way > 0 ? v.route.stopIds[i] : v.route.stopIds[v.route.stopIds.length - 1 - i], at = city.transit!.stops.find((x) => x.id === id)!.at;
      expect(dist(placeOn(v, s.s).at, at)).toBeLessThan(18);
      const here = (t: number): number => runningOn(v, v.phase + t).find((r) => r.id === `${v.id}0`)!.s;
      expect(here(s.from + 0.1)).toBeCloseTo(here(s.till - 0.1), 6);
      expect(s.till - s.from).toBeGreaterThan(4);
    });
  });

  it('keep the routes clear of each other', () => {
    for (let t = 0; t < DAY; t += 2) {
      const all = tramServices(city).flatMap((v) => runningOn(v, t)).map((r) => ({ r, ...placeOn(r.service, r.s) }));
      for (const a of all) for (const b of all) {
        if (a.r.service.route === b.r.service.route || a.dir.x * b.dir.x + a.dir.y * b.dir.y <= -0.5) continue;
        expect(dist(a.at, b.at)).toBeGreaterThan(25);
      }
    }
  });
});

describe('the trams drawn', () => {
  let scene: Scene, view: TramView, at: Vec2 & { z: number };
  beforeAll(() => {
    // in the middle of a tram street, a little way from a stop
    const v = tramServices(city)[0];
    const p = placeOn(v, v.stops[8].s + 60).at;
    const all = buildScene(city, { pos: p }, 250);
    scene = { ...all, lines: all.lines.filter((l) => l.kind === 'tram') }; // no train goes by
    at = { ...p, z: heightAt(city.terrain, p.x, p.y) + 1.7 };
    view = makeTrams(THREE, makeKit(THREE), city);
    view.street(scene);
  });

  it('are on the left-hand track, at the height of the street, and stay as the viewer steps on', () => {
    const tracks = scene.lines.filter((l) => l.kind === 'tram');
    let seen = 0;
    for (let t = 0; t < DAY; t += 7) {
      view.place(t, at);
      for (const x of view.shown()) {
        seen++;
        const near = Math.min(...tracks.map((l) => projectToPolyline(l.pts, x.at).dist));
        expect(near).toBeGreaterThan(0.9);
        expect(near).toBeLessThan(2.1);
      }
      view.all.updateMatrixWorld(true);
      for (const g of view.all.children) {
        if (!g.visible) continue;
        const p = { x: g.position.x, y: g.position.z };
        const l = tracks.map((k) => ({ k, d: projectToPolyline(k.pts, p).dist })).sort((a, b) => a.d - b.d)[0].k;
        const i = l.pts.reduce((best, q, j) => (dist(q, p) < dist(l.pts[best], p) ? j : best), 0);
        expect(Math.abs(g.position.y - l.z[i])).toBeLessThan(0.8);
        // upright
        expect(new THREE.Vector3(0, 1, 0).applyQuaternion(g.quaternion).y).toBeGreaterThan(0.95);
      }
    }
    expect(seen).toBeGreaterThan(20);
    view.place(100, at);
    const before = view.shown();
    view.street({ ...scene, ...{ lines: buildScene(city, { pos: { x: at.x + 5, y: at.y } }, 250).lines.filter((l) => l.kind === 'tram') } });
    view.place(100, at);
    expect(view.shown().map((x) => x.id)).toEqual(before.map((x) => x.id));
    view.street(scene);
  });

  it('pass the viewer between the tracks, but fade when they would go through', () => {
    const v = tramServices(city)[0];
    let t = 0;
    for (let k = 0; k < DAY * 4; k++) { const r = runningOn(v, k / 4).find((x) => dist(placeOn(v, x.s).at, at) < 1.5); if (r) { t = k / 4; break; } }
    const { dir } = placeOn(v, v.stops[8].s + 60), mine = (): number => view.shown().find((x) => x.id.startsWith(v.id) && dist(x.at, at) < 6)!.solid;
    view.place(t, at);
    expect(mine()).toBeGreaterThan(0.9);
    // on the track itself
    view.place(t, { x: at.x + dir.y * 1.5, y: at.y - dir.x * 1.5, z: at.z });
    expect(view.shown().filter((x) => x.id.startsWith(v.id) && dist(x.at, at) < 6).every((x) => x.solid < 0.05)).toBe(true);
  });

  it('come to nothing where no trams run, and free what they used', () => {
    view.street({ lines: [], roads: [] });
    expect(view.any()).toBe(false);
    expect(view.place(100, at)).toBe(false);
    expect(view.all.visible).toBe(false);
    view.dispose();
  });
});

describe('where the trains are', () => {
  it('run both ways on every line in the open every 7.5 minutes, and never touch, at junctions either', () => {
    let passed = 0;
    for (const c of [city, generateCity(202, { size: 8000 })]) {
      const all = trainServices(c), lines = c.transit!.routes.filter((r) => r.mode === 'rail' && all.some((v) => v.route === r));
      // a line may be in two parts, whose trains go to one platform and the other of an island in turn
      for (const r of lines) for (const way of [1, -1]) expect(all.filter((v) => v.route === r && v.way === way).reduce((n, v) => n + 1 / v.every, 0)).toBeCloseTo(1 / 450, 9);
      for (const v of all) expect(v.track!.every((t) => t !== null), v.id).toBe(true);
      const long = KIND.rail.sections * KIND.rail.length;
      /** Points along a train, on its own track. */
      const body = (r: Running): Vec2[] => Array.from({ length: 14 }, (_, k) => {
        const { at, dir } = placeOn(r.service, Math.max(0, Math.min(r.service.along[r.service.along.length - 1], r.s + ((k - 6.5) * long) / 13)));
        return { x: at.x + dir.y * KIND.rail.side, y: at.y - dir.x * KIND.rail.side };
      });
      for (let t = 0; t < 900; t++) {
        const now = all.flatMap((v) => runningOn(v, t)).map((r) => ({ r, p: placeOn(r.service, r.s) }));
        now.forEach((a, i) => now.slice(0, i).forEach((b) => {
          if (dist(a.p.at, b.p.at) > long + 10) return;
          passed++;
          const near = Math.min(...body(a.r).flatMap((p) => body(b.r).map((q) => dist(p, q))));
          expect(near, `${a.r.id} ${b.r.id} at ${t} s`).toBeGreaterThan(2.8);
          // one behind another keeps well back
          if (a.p.dir.x * b.p.dir.x + a.p.dir.y * b.p.dir.y > 0) expect(dist(a.p.at, b.p.at)).toBeGreaterThan(long + 20);
        }));
      }
    }
    expect(passed).toBeGreaterThan(20); // they do go by each other
  }, 60_000);

  it('keep to a sensible speed, however close their stations are', () => {
    for (const v of trainServices(city)) for (let t = 0, was = new Map<string, number>(); t < v.every; t++) {
      const now = new Map(runningOn(v, t).map((r) => [r.id, r.s]));
      for (const [id, s] of now) if (was.has(id)) { expect(s - was.get(id)!).toBeGreaterThanOrEqual(-1e-6); expect(s - was.get(id)!).toBeLessThan(22.3); }
      was = now;
    }
  });

  it('come once the stops are there, if street view was opened before them', () => {
    const early = { ...city, transit: null };
    buildScene(early, { pos: city.transit!.stops[0].at }, 60);
    expect([tramServices(early).length, trainServices(early).length]).toEqual([0, 0]);
    early.transit = city.transit as never;
    expect(tramServices(early)).toHaveLength(tramServices(city).length);
    expect(trainServices(early)).toHaveLength(trainServices(city).length);
    // nor do trees and benches stay on lines and stops that came after them
    const at = city.transit!.stops[0].at;
    expect(buildScene(early, { pos: at }, 120)).toEqual(buildScene(city, { pos: at }, 120));
  });

  it('stand alongside the platform at their stations', () => {
    let beside = 0, all = 0;
    for (const v of trainServices(city)) v.stops.forEach((s, i) => {
      const id = v.way > 0 ? v.route.stopIds[i] : v.route.stopIds[v.route.stopIds.length - 1 - i], stop = city.transit!.stops.find((x) => x.id === id)!;
      const at = placeOn(v, s.s), here = platformsOf(worldOf(city), stop.railNode!);
      all++;
      // the platform is on the train's left
      if (here.some((f) => dist(at.at, f.pts[Math.floor(f.pts.length / 2)]) < 10 && ((f.pts[1].x - f.pts[0].x) * at.dir.x + (f.pts[1].y - f.pts[0].y) * at.dir.y) * f.side < 0)) beside++;
      expect(s.till - s.from).toBeGreaterThan(8);
    });
    console.log(`${beside} of ${all} calls beside the platform`);
    expect(beside / all).toBeGreaterThan(0.95); // where three lines meet there is not room for all six
  });

  it('are solid while they stand at either end of a line', () => {
    const view = makeTrams(THREE, makeKit(THREE), city);
    let ends = 0;
    for (const v of trainServices(city)) for (const k of [0, v.stops.length - 1]) {
      const { s, from, till } = v.stops[k], p = placeOn(v, s);
      if (ends >= 12) continue;
      const scene = buildScene(city, { pos: p.at }, 250), eye = { x: p.at.x - p.dir.y * 12, y: p.at.y + p.dir.x * 12 };
      view.street(scene);
      view.place(v.phase + (from + till) / 2, { ...eye, z: heightAt(city.terrain, eye.x, eye.y) + 1.7 });
      const mine = view.shown().filter((x) => x.id.startsWith(v.id) && dist(x.at, p.at) < 12);
      expect(mine.map((x) => x.solid), `${v.id} at ${k}`).toEqual([1]);
      ends++;
    }
    view.dispose();
  }, 30_000);

  it('are drawn on the rails, below a bridge and not faded for someone on it, and through nobody', () => {
    const v = trainServices(city)[0], view = makeTrams(THREE, makeKit(THREE), city), s0 = v.stops[1], m = placeOn(v, s0.s + 120), p = { x: m.at.x + m.dir.y * KIND.rail.side, y: m.at.y - m.dir.x * KIND.rail.side };
    const s = buildScene(city, { pos: p }, 250);
    view.street(s);
    let t = 0;
    while (!runningOn(v, t).some((r) => Math.abs(r.s - s0.s - 120) < 5)) t += 0.5;
    const eye = { ...p, z: heightAt(city.terrain, p.x, p.y) + 1.7 };
    expect(view.place(t, eye)).toBe(true);
    const mine = (): number => view.shown().find((x) => x.id.startsWith(v.id) && dist(x.at, p) < 12)?.solid ?? 0; // the middle carriage
    expect(mine()).toBeLessThan(0.05);
    view.place(t, { ...eye, z: eye.z + 6 });
    expect(mine()).toBe(1);
    view.all.updateMatrixWorld(true);
    const rails = s.lines.filter((l) => l.kind === 'rail');
    for (const g of view.all.children) if (g.visible) {
      const q = { x: g.position.x, y: g.position.z }, l = rails.map((k) => ({ k, d: projectToPolyline(k.pts, q).dist })).sort((a, b) => a.d - b.d)[0];
      expect(Math.abs(l.d - KIND.rail.side)).toBeLessThan(0.3); // on its own track
      const i = l.k.pts.reduce((best, x, j) => (dist(x, q) < dist(l.k.pts[best], q) ? j : best), 0);
      expect(Math.abs(g.position.y - l.k.z[i] - 0.34)).toBeLessThan(0.7);
    }
    view.dispose();
  });
});
