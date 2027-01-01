import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon } from '../../src/core/geom';
import { sunkBy } from '../../src/street/cuttings';
import type { Vec2 } from '../../src/core/geom';
import { makeRng } from '../../src/core/rng';
import { generateCity } from '../../src/gen/city';
import { heightAt, slopeAt } from '../../src/gen/terrain';
import type { City, Plot } from '../../src/model/types';
import { lookOf } from '../../src/street/looks';
import { buildScene } from '../../src/street/scene';
import type { Scene } from '../../src/street/types';
import type { Viewpoint } from '../../src/street/types';
import { viewpointAt } from '../../src/street/walk';

const R = 250;
let city: City;
let vps: Viewpoint[] = [];
let scenes: Scene[] = [];
const centroid = (p: Plot): Vec2 => ({ x: p.footprint.reduce((s, q) => s + q.x, 0) / 4, y: p.footprint.reduce((s, q) => s + q.y, 0) / 4 });
const same = (a: Vec2, b: Vec2): boolean => Math.abs(a.x - b.x) <= 0.01 && Math.abs(a.y - b.y) <= 0.01;

beforeAll(() => {
  city = generateCity(1, { size: 15000 });
  const rng = makeRng(20261220);
  // 19 seeded points near plots, and the steepest plot of a 2000-plot sample
  const sample = Array.from({ length: 2000 }, () => city.plots[rng.int(0, city.plots.length - 1)]);
  const steepest = sample.reduce((b, p) => (slopeAt(city.terrain, centroid(p).x, centroid(p).y) > slopeAt(city.terrain, centroid(b).x, centroid(b).y) ? p : b));
  const picks = [...sample.slice(0, 19), steepest];
  for (const p of picks) {
    const c = centroid(p);
    const v = viewpointAt(city, { x: c.x + rng.range(-20, 20), y: c.y + rng.range(-20, 20) });
    if (v) vps.push(v);
  }
  expect(vps.length).toBeGreaterThanOrEqual(18);
  scenes = vps.map((v) => buildScene(city, v));
}, 300_000);

describe('buildScene (seed 1 at 15000)', () => {
  it('has exactly the buildings within the radius', () => {
    vps.forEach((v, k) => {
      const ids = new Set(scenes[k].buildings.map((b) => b.plotId));
      for (const b of scenes[k].buildings) {
        const c = centroid({ footprint: b.footprint } as Plot);
        expect(dist(c, v.pos)).toBeLessThanOrEqual(R + 30);
      }
      for (const p of city.plots) {
        const d = Math.abs(centroid(p).x - v.pos.x) < R && Math.abs(centroid(p).y - v.pos.y) < R ? dist(centroid(p), v.pos) : Infinity;
        if (d <= R - 30 && lookOf(city, p)) expect(ids.has(p.id)).toBe(true);
      }
    });
  });

  it('gives no building to gap sites', () => {
    const gaps = new Set(city.plots.filter((p) => p.type === 'gap_site').map((p) => p.id));
    expect(gaps.size).toBeGreaterThan(0);
    for (const s of scenes) for (const b of s.buildings) expect(gaps.has(b.plotId)).toBe(false);
    for (const p of city.plots.filter((q) => q.type === 'gap_site').slice(0, 50)) expect(lookOf(city, p)).toBeNull();
  });

  it('storeys follow the type table', () => {
    const range: Record<string, [number, number]> = { tenement: [3, 4], terrace: [2, 2], semi: [2, 2], detached: [2, 2], villa: [2, 3], flats: [4, 6], tower: [12, 20], office: [4, 8], shop: [1, 2], shop_with_flats: [3, 4], halls: [4, 6] };
    const byId = new Map(city.plots.map((p) => [p.id, p]));
    const walls = new Set<string>();
    let tenements = 0;
    for (const s of scenes) for (const b of s.buildings) {
      const p = byId.get(b.plotId)!;
      const r = range[p.type];
      if (r) { expect(b.storeys).toBeGreaterThanOrEqual(r[0]); expect(b.storeys).toBeLessThanOrEqual(r[1]); }
      else { expect(b.storeys).toBeGreaterThanOrEqual(1); expect(b.storeys).toBeLessThanOrEqual(6); }
      if (p.type === 'tenement') { tenements++; walls.add(b.wall); }
    }
    expect(tenements).toBeGreaterThan(0);
    // both sandstones occur: red-ish (r well above b) and blond (g well above b, r-g small)
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const red = [...walls].filter((w) => { const [r, g] = rgb(w); return r - g > 55; });
    const blond = [...walls].filter((w) => { const [r, g] = rgb(w); return r - g <= 55; });
    expect(red.length).toBeGreaterThan(0);
    expect(blond.length).toBeGreaterThan(0);
  });

  it('towers and offices are flat, houses and villas are not', () => {
    const byId = new Map(city.plots.map((p) => [p.id, p]));
    for (const s of scenes) for (const b of s.buildings) {
      const t = byId.get(b.plotId)!.type;
      if (t === 'tower' || t === 'office' || t === 'flats') expect(b.roof).toBe('flat');
      if (t === 'terrace' || t === 'semi' || t === 'detached' || t === 'villa') expect(b.roof).not.toBe('flat');
    }
  });

  it('shop signs are business names of that plot; doors carry the house number', () => {
    const names = new Map<string, string[]>();
    for (const b of city.businesses) names.set(b.plotId, [...(names.get(b.plotId) ?? []), b.name]);
    const byId = new Map(city.plots.map((p) => [p.id, p]));
    let signs = 0;
    for (const s of scenes) for (const b of s.buildings) {
      const p = byId.get(b.plotId)!;
      if (p.entrance) expect(b.sign).toBe(p.address.name);
      else if ((p.type === 'shop' || p.type === 'shop_with_flats') && names.has(p.id)) { expect(names.get(p.id)).toContain(b.sign); signs++; }
      else if (p.type !== 'shop' && p.type !== 'shop_with_flats') expect(b.sign).toBeNull();
      expect(b.doors.length).toBeGreaterThan(0);
      if (p.address.number !== undefined) expect(b.doors[0].label).toBe(`${p.address.number}`);
    }
    expect(signs).toBeGreaterThan(0);
  });

  it('stands buildings on the ground at the lowest corner, the walls running up to the floor', () => {
    const byId = new Map(city.plots.map((p) => [p.id, p]));
    let maxPlinth = 0;
    for (const s of scenes) for (const b of s.buildings) {
      const hs = byId.get(b.plotId)!.footprint.map((q) => heightAt(city.terrain, q.x, q.y));
      expect(b.base).toBe(Math.min(...hs));
      expect(b.plinth).toBeGreaterThanOrEqual(0);
      maxPlinth = Math.max(maxPlinth, b.plinth);
    }
    // the steepest sampled street has a building on a real slope
    const last = scenes[scenes.length - 1];
    expect(Math.max(...last.buildings.map((b) => b.plinth))).toBeGreaterThan(1);
  });

  it('map agreement: stations, transit stops and water within the radius are in the scene', () => {
    let stations = 0, stops = 0, waters = 0;
    // the 20 viewpoints plus targeted ones: beside underground entrances, trams and the river
    const targets: Vec2[] = [];
    const doors = new Map(city.plots.filter((p) => p.entrance).map((p) => [p.entrance!.stop, p.entrance!.door]));
    for (const n of city.rail.nodes) if (n.station?.underground) targets.push(doors.get(`r${n.id}`)!);
    for (const st of city.transit!.stops) if (st.id.startsWith('u')) targets.push(st.at);
    for (const r of city.transit!.routes.filter((q) => q.mode === 'tram')) targets.push(r.track[Math.floor(r.track.length / 2)]);
    for (const w of city.water) if (w.kind !== 'dock') targets.push(w.centreline[Math.floor(w.centreline.length / 2)]);
    const extra = targets.slice(0, 40).map((t) => viewpointAt(city, t)).filter((v): v is Viewpoint => !!v);
    const all = [...vps, ...extra];
    const allScenes = [...scenes, ...extra.map((v) => buildScene(city, v))];
    all.forEach((v, k) => {
      const s = allScenes[k];
      const near = (p: Vec2): boolean => dist(p, v.pos) <= R - 10;
      const has = (p: Vec2): boolean => s.markers.some((m) => same(m.at, p));
      for (const n of city.rail.nodes) {
        if (!n.station) continue;
        if (sunkBy(city, n.id) > 0) { // over its platforms, down in the cutting
          if (dist(n, v.pos) <= R - 90) { expect(s.markers.some((m) => m.kind === 'station' && m.text === n.station!.name && dist(m.at, n) < 80)).toBe(true); stations++; }
          continue;
        }
        const at = n.station.underground ? doors.get(`r${n.id}`)! : n;
        if (at && near(at)) { expect(has(at)).toBe(true); stations++; }
        // an underground station is never marked at its own (ground-level) node position
        if (n.station.underground && (!at || !same(at, n)) && near(n)) expect(has(n)).toBe(false);
      }
      for (const st of city.transit!.stops) {
        const modes = st.routeIds.map((id) => city.transit!.routes.find((r) => r.id === id)!.mode);
        // underground stops, and rail stops on an underground station node, are marked at their entrance door
        if (st.railNode !== undefined && sunkBy(city, st.railNode) > 0) continue; // looked at above
        const at = doors.get(st.id) ?? st.at;
        if (near(at)) { expect(has(at)).toBe(true); stops++; }
        const expected = modes.includes('underground') || modes.includes('rail') ? 'station' : modes.includes('tram') ? 'tram_stop' : 'bus_stop';
        if (near(at)) expect(s.markers.some((m) => same(m.at, at) && m.kind === expected)).toBe(true);
      }
      for (const w of city.water) {
        if (w.polygon.some(near)) { expect(s.water.some((x) => x.id === w.id)).toBe(true); waters++; }
      }
    });
    console.log(`map agreement checked: ${stations} stations, ${stops} stops, ${waters} water bodies`);
  });

  it('water is clipped to the scene square, so a long river is never drawn whole at one level', () => {
    let clipped = 0;
    for (const s of scenes) for (const w of s.water) {
      expect(w.polygon.length).toBeGreaterThanOrEqual(3);
      for (const p of w.polygon) {
        expect(Math.abs(p.x - s.centre.x)).toBeLessThanOrEqual(s.radius + 1e-6);
        expect(Math.abs(p.y - s.centre.y)).toBeLessThanOrEqual(s.radius + 1e-6);
      }
      const body = city.water.find((b) => b.id === w.id)!;
      if (w.polygon.length < body.polygon.length) clipped++;
    }
    expect(clipped).toBeGreaterThan(0);
  });

  it('draws no underground rail and no underground station at ground level', () => {
    const tunnelPts = city.rail.edges.filter((e) => e.tunnel);
    expect(tunnelPts.length).toBeGreaterThan(0);
    for (const s of scenes) for (const ln of s.lines) {
      if (ln.kind !== 'rail') continue;
      for (const e of tunnelPts) {
        // a surface line never runs along a tunnel edge's interior points
        const interior = e.pts.slice(1, -1);
        for (const p of interior) expect(ln.pts.some((q) => same(q, p))).toBe(false);
      }
    }
  });

  it('puts bridge decks above the water beneath', () => {
    let checked = 0;
    // check across every bridge near the viewpoints, plus a wider scan of bridge edges
    const all = scenes.flatMap((s) => s.roads.filter((r) => r.bridge).map((r) => ({ r, s })));
    const extra: { r: Scene['roads'][0]; s: Scene }[] = [];
    for (const e of city.roads.edges.filter((q) => q.bridge).slice(0, 15)) {
      const mid = e.pts[Math.floor(e.pts.length / 2)];
      const s = buildScene(city, { pos: mid });
      extra.push(...s.roads.filter((r) => r.bridge).map((r) => ({ r, s })));
    }
    for (const { r, s } of [...all, ...extra]) {
      for (let i = 0; i < r.pts.length; i++) {
        for (const w of s.water) if (pointInPolygon(r.pts[i], w.polygon)) { expect(r.z[i]).toBeGreaterThan(w.level); checked++; }
      }
      // no steeper than a street
      for (let i = 1; i < r.pts.length; i++) expect(Math.abs(r.z[i] - r.z[i - 1])).toBeLessThanOrEqual(0.25 * Math.hypot(r.pts[i].x - r.pts[i - 1].x, r.pts[i].y - r.pts[i - 1].y) + 1e-6);
    }
    expect(extra.length + all.length).toBeGreaterThan(0);
    console.log(`bridge points above water checked: ${checked}`);
  });

  it('is deterministic, including after building other scenes', () => {
    const a = buildScene(city, vps[0]);
    for (const v of vps.slice(1, 6)) buildScene(city, v);
    expect(buildScene(city, vps[0])).toEqual(a);
    expect(a).toEqual(scenes[0]);
  });

  it('a plot looks the same from any viewpoint', () => {
    const [v0, v1] = [vps[0], vps[1]];
    const a = buildScene(city, v0, 400), b = buildScene(city, { pos: { x: v0.pos.x + 60, y: v0.pos.y - 40 } }, 400);
    const bm = new Map(b.buildings.map((x) => [x.plotId, x]));
    let n = 0;
    for (const x of a.buildings) {
      const y = bm.get(x.plotId);
      if (y) { expect(y).toEqual(x); n++; }
    }
    expect(n).toBeGreaterThan(20);
    expect(v1).toBeDefined();
  });

  it('builds in under 150 ms (median)', () => {
    const times = vps.map((v) => { const t0 = performance.now(); buildScene(city, v); return performance.now() - t0; }).sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`buildScene median ${median.toFixed(1)} ms, max ${times[times.length - 1].toFixed(1)} ms over ${times.length} viewpoints`);
    expect(median).toBeLessThan(150);
  });
});

describe('station entrances in the street view', () => {
  let c: City;
  beforeAll(() => { c = generateCity(4, { size: 4000 }); }, 120_000);
  const entrances = () => c.plots.filter((p) => p.entrance);

  it('an own building: one storey, flat roof, the station\'s name over its one door', () => {
    const own = entrances().filter((p) => p.type === 'underground_entrance');
    expect(own.length).toBeGreaterThan(0);
    for (const p of own) {
      const look = lookOf(c, p)!;
      expect(look).toMatchObject({ storeys: 1, roof: 'flat', sign: p.address.name });
      expect(look.doors.length).toBe(1);
      expect(dist(look.doors[0].at, p.entrance!.door)).toBeLessThan(0.01);
      expect(look.entrance).toEqual({ at: p.entrance!.door, label: p.entrance!.line === 'subway' ? 'SUBWAY' : 'RAILWAY' });
    }
  });

  it('a host has the station\'s sign over the door bay, and keeps its storeys', () => {
    const hosts = entrances().filter((p) => p.type !== 'underground_entrance');
    expect(hosts.length).toBeGreaterThan(1);
    for (const p of hosts) {
      const look = lookOf(c, p)!;
      expect(look.sign).toBe(p.address.name);
      expect(look.entrance!.at).toEqual(p.entrance!.door);
      expect(look.storeys).toBeGreaterThanOrEqual(3);
    }
    expect(lookOf(c, c.plots.find((p) => p.type === 'tenement' && !p.entrance)!)!.entrance).toBeNull();
  });

  it('the scene puts the doorway on the ground at the door', () => {
    for (const p of entrances()) {
      const door = p.entrance!.door;
      const b = buildScene(c, { pos: door }).buildings.find((x) => x.plotId === p.id)!;
      const z = b.entrance!.z!;
      expect(z).toBeGreaterThanOrEqual(b.base);
      expect(z).toBeLessThanOrEqual(b.base + b.plinth);
      const g = heightAt(c.terrain, door.x, door.y);
      // never below the true ground (the drawn mesh may stand a little above it, and must not bury the doorway)
      expect(z).toBeGreaterThanOrEqual(Math.min(g, b.base + b.plinth) - 1e-9);
      expect(z).toBeLessThan(g + 1.5);
    }
  });

  it('the station marker stands at the door, marked as an entrance', () => {
    for (const p of entrances()) {
      const door = p.entrance!.door;
      const s = buildScene({ ...c, transit: p.entrance!.line === 'subway' ? c.transit : null }, { pos: door });
      const m = s.markers.filter((k) => k.kind === 'station' && same(k.at, door));
      expect(m.length, p.address.name).toBe(1);
      expect(m[0].entrance).toBe(true);
      expect(p.address.name).toContain(m[0].text);
    }
  });
});
