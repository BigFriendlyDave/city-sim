import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { makeKit } from '../../src/map/textures';
import { makeTrams } from '../../src/map/trams3d';
import type { TramView } from '../../src/map/trams3d';
import type { City } from '../../src/model/types';
import { buildScene } from '../../src/street/scene';
import { placeOn, runningOn, tramServices } from '../../src/street/services';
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
  let scene: Scene, view: TramView, at: Vec2;
  beforeAll(() => {
    // in the middle of a tram street, a little way from a stop
    const v = tramServices(city)[0];
    at = placeOn(v, v.stops[8].s + 60).at;
    scene = buildScene(city, { pos: at }, 250);
    view = makeTrams(THREE, makeKit(THREE), city);
    view.street(scene.lines);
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
    view.street(buildScene(city, { pos: { x: at.x + 5, y: at.y } }, 250).lines);
    view.place(100, at);
    expect(view.shown().map((x) => x.id)).toEqual(before.map((x) => x.id));
    view.street(scene.lines);
  });

  it('pass the viewer between the tracks, but fade when they would go through', () => {
    const v = tramServices(city)[0];
    let t = 0;
    for (let k = 0; k < DAY * 4; k++) { const r = runningOn(v, k / 4).find((x) => dist(placeOn(v, x.s).at, at) < 1.5); if (r) { t = k / 4; break; } }
    const { dir } = placeOn(v, v.stops[8].s + 60), mine = (): number => view.shown().find((x) => x.id.startsWith(v.id) && dist(x.at, at) < 6)!.solid;
    view.place(t, at);
    expect(mine()).toBeGreaterThan(0.9);
    // on the track itself
    view.place(t, { x: at.x + dir.y * 1.5, y: at.y - dir.x * 1.5 });
    expect(view.shown().filter((x) => x.id.startsWith(v.id) && dist(x.at, at) < 6).every((x) => x.solid < 0.05)).toBe(true);
  });

  it('come to nothing where no trams run, and free what they used', () => {
    view.street([]);
    expect(view.any()).toBe(false);
    expect(view.place(100, at)).toBe(false);
    expect(view.all.visible).toBe(false);
    view.dispose();
  });
});
