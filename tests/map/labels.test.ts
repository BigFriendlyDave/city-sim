import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { nameRivers } from '../../src/gen/names';
import { Camera } from '../../src/map/camera';
import { drawLabels, NameLog, placeStopLabels, placeWaterLabels, Placed, RIVER_MIN_Z, TRIBUTARY_MIN_Z, UNI_LABEL_MAX_Z, UNI_LABEL_MIN_Z } from '../../src/map/labels';
import { generateCity } from '../../src/gen/city';
import { stopMode } from '../../src/map/search';
import { stopLabelDx } from '../../src/map/stoplabels';
import { entranceOf } from '../../src/map/picking';
import { SELECT_R_PX, STATION_R_PX } from '../../src/map/style';
import type { Box, StopLabel } from '../../src/map/labels';
import type { City, TransitStop } from '../../src/model/types';
import type { WaterBody } from '../../src/model/types';
import type { WaterLabel } from '../../src/map/labels';

/** About 6.5 px per character of the 13 px italic water font. */
const measure = (t: string): number => t.length * 6.5;
const FONT_PX = 13;

/** The centreline resampled every 25 m, with the water width at each sample. */
function resample(wb: WaterBody): { x: number; y: number; w: number }[] {
  const out: { x: number; y: number; w: number }[] = [];
  const c = wb.centreline;
  for (let i = 1; i < c.length; i++) {
    const l = Math.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y);
    const n = Math.max(1, Math.ceil(l / 25));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: c[i - 1].x + (c[i].x - c[i - 1].x) * t, y: c[i - 1].y + (c[i].y - c[i - 1].y) * t, w: wb.width[i - 1] + (wb.width[i] - wb.width[i - 1]) * t });
    }
  }
  const e = c[c.length - 1];
  out.push({ x: e.x, y: e.y, w: wb.width[wb.width.length - 1] });
  return out;
}

/**
 * Worst miss (px) of the water's centreline against the label's corridor: from the centreline point
 * nearest the label centre, walk both ways until the point's projection on the text axis reaches half
 * the label length; every point on the way must be within half the font height plus the water's
 * half-width of the axis. A walk that never reaches the label's end (the river turns away) counts as
 * Infinity.
 */
function corridorMiss(l: WaterLabel, wb: WaterBody, cam: Camera): number {
  const pts = resample(wb);
  const c = cam.toWorld(l.x, l.y);
  const ux = Math.cos(l.angle), uy = Math.sin(l.angle);
  const half = (measure(l.name) * cam.mpp) / 2;
  let i0 = 0, best = Infinity;
  pts.forEach((p, i) => { const d = Math.hypot(p.x - c.x, p.y - c.y); if (d < best) { best = d; i0 = i; } });
  let worst = 0;
  for (const dir of [1, -1]) {
    let reached = false;
    for (let i = i0, walked = 0; i >= 0 && i < pts.length && walked < 4 * half; i += dir, walked += 25) {
      const p = pts[i];
      const along = (p.x - c.x) * ux + (p.y - c.y) * uy;
      const off = Math.abs(-(p.x - c.x) * uy + (p.y - c.y) * ux);
      worst = Math.max(worst, (off - p.w / 2) / cam.mpp - FONT_PX / 2);
      if (Math.abs(along) >= half) { reached = true; break; }
    }
    if (!reached) return Infinity;
  }
  return worst;
}

/** The body a label names: by its name, or a Pittsburgh-like 'river' by its upstream reach's name. */
function bodyOf(water: WaterBody[], name: string): WaterBody {
  return water.find((b) => b.name === name) ?? water.find((b) => b.nameUpstream === name)!;
}

/** Chainage along wb's centreline of the point nearest p. */
function chainageNear(wb: WaterBody, p: { x: number; y: number }): number {
  const c = wb.centreline;
  let best = Infinity, at = 0, acc = 0;
  for (let i = 1; i < c.length; i++) {
    const ax = c[i - 1].x, ay = c[i - 1].y, dx = c[i].x - ax, dy = c[i].y - ay;
    const l2 = dx * dx + dy * dy, l = Math.sqrt(l2);
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / l2));
    const d = Math.hypot(ax + dx * t - p.x, ay + dy * t - p.y);
    if (d < best) { best = d; at = acc + l * t; }
    acc += l;
  }
  return at;
}

describe('water labels in a Pittsburgh-like city', () => {
  // seed 8: river A (upstream name) and river B meet at the city; the joined river takes another name
  it('seed 8 full size: labels river B and both names of the main river, each on its own reach, on the map', () => {
    const size = 15000;
    const water = generateWater(8, generateTerrain(8, size)).bodies;
    nameRivers(8, water);
    const main = water.find((b) => b.id === 'river')!, b = water.find((x) => x.id === 'river-b')!;
    expect(main.nameUpstream).toBeDefined();
    expect(main.nameUpstream).not.toBe(main.name);
    const cam = new Camera(size);
    cam.resize(1280, 800);
    cam.fit();
    const labels = placeWaterLabels(water, cam, cam.zoomLevel(), measure, new Placed());
    console.log(`Pittsburgh seed 8: ${labels.map((l) => `${l.name} @${Math.round(l.x)},${Math.round(l.y)}`).join('; ')}`);
    const named = (n: string | undefined): WaterLabel[] => labels.filter((l) => l.name === n);
    expect(named(b.name).length).toBeGreaterThanOrEqual(1);
    expect(named(main.name).length).toBeGreaterThanOrEqual(1);
    expect(named(main.nameUpstream).length).toBeGreaterThanOrEqual(1);
    // the upstream name only above the confluence, the joined name only below it
    for (const l of named(main.nameUpstream)) expect(chainageNear(main, cam.toWorld(l.x, l.y))).toBeLessThan(main.splitS!);
    for (const l of named(main.name)) expect(chainageNear(main, cam.toWorld(l.x, l.y))).toBeGreaterThan(main.splitS!);
    const m0 = cam.toScreen(0, 0), m1 = cam.toScreen(size, size);
    for (const l of labels) {
      expect(l.box.x0 >= m0.x && l.box.y0 >= m0.y && l.box.x1 <= m1.x && l.box.y1 <= m1.y, `${l.name} on the map`).toBe(true);
      expect(corridorMiss(l, bodyOf(water, l.name), cam), `${l.name} along the water`).toBeLessThanOrEqual(0.5);
    }
  }, 60000);
});

describe('water labels at whole-city zoom', () => {
  for (const [seed, size] of [[1, 15000], [1, 4000], [2, 15000]]) {
    it(`seed ${seed} size ${size}: both tributaries named, main river at least twice, labels on the map and along the water`, () => {
      const water = generateWater(seed, generateTerrain(seed, size)).bodies;
      nameRivers(seed, water);
      const cam = new Camera(size);
      cam.resize(1280, 800);
      cam.fit();
      const z = cam.zoomLevel();
      expect(z).toBeGreaterThanOrEqual(Math.max(RIVER_MIN_Z, TRIBUTARY_MIN_Z));
      const labels = placeWaterLabels(water, cam, z, measure, new Placed());
      const count = (id: string): number => labels.filter((l) => l.name === water.find((b) => b.id === id)!.name).length;
      const river = water.find((b) => b.kind === 'river')!;
      console.log(`seed ${seed} size ${size} z ${z}: ${labels.map((l) => `${l.name} @${Math.round(l.x)},${Math.round(l.y)} ${Math.round((l.angle * 180) / Math.PI)}deg`).join('; ')}`);
      expect(count(river.id)).toBeGreaterThanOrEqual(2);
      expect(count('tributary-city')).toBeGreaterThanOrEqual(1);
      expect(count('tributary-far')).toBeGreaterThanOrEqual(1);
      // no two placed labels overlap; each lies on screen and on the map, along its water
      const m0 = cam.toScreen(0, 0), m1 = cam.toScreen(size, size);
      const bad: string[] = [];
      for (let i = 0; i < labels.length; i++) {
        const a = labels[i].box;
        const at = `${labels[i].name} at ${Math.round(labels[i].x)},${Math.round(labels[i].y)}`;
        if (!(a.x0 >= 0 && a.y0 >= 0 && a.x1 <= cam.w && a.y1 <= cam.h)) bad.push(`${at} off screen`);
        if (!(a.x0 >= m0.x && a.y0 >= m0.y && a.x1 <= m1.x && a.y1 <= m1.y)) bad.push(`${at} off the map`);
        const miss = corridorMiss(labels[i], bodyOf(water, labels[i].name), cam);
        if (miss > 0.5) bad.push(`${at} leaves the water by ${miss.toFixed(1)} px`);
        for (let j = i + 1; j < labels.length; j++) {
          const b = labels[j].box;
          expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0).toBe(false);
        }
      }
      expect(bad).toEqual([]);
    }, 30000);
  }
});

describe('stop labels', () => {
  const city = generateCity(1, { size: 6000 });
  const t = city.transit!;
  const sm = (t2: TransitStop): string => stopMode(t, t2);
  const byId = new Map(t.stops.map((x) => [x.id, x]));
  const meas = (txt: string, bus: boolean): number => txt.length * (bus ? 5.5 : 6.5);
  const rapidMeas = (txt: string): number => meas(txt, false);
  const busMeas = (txt: string): number => meas(txt, true);
  const mkCam = (c: City): Camera => { const cam = new Camera(c.size); cam.resize(1280, 800); return cam; };
  const at = (c: City, p: { x: number; y: number }, z: number): Camera => {
    const cam = mkCam(c);
    cam.flyTo(p, c.size / (256 * 2 ** z));
    return cam;
  };
  const overlap = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  const busiest = (kind: 'bus' | 'tram'): TransitStop => t.stops.filter((x) => sm(x) === kind).sort((a, b) => b.routeIds.length - a.routeIds.length || (a.id < b.id ? -1 : 1))[0];
  const busColour = t.routes.find((r) => r.mode === 'bus')!.colour;
  const near = (a: TransitStop, b: TransitStop): boolean => Math.hypot(a.at.x - b.at.x, a.at.y - b.at.y) <= 150;

  it('subway and tram names from zoom 5', () => {
    const tram = busiest('tram');
    const run = (z: number): StopLabel[] => placeStopLabels(city, at(city, tram.at, z), z, 'rapid', rapidMeas, new Placed(), new NameLog());
    expect(run(4)).toEqual([]);
    const out = run(5);
    expect(out.length).toBeGreaterThan(0);
    for (const l of out) { const m = sm(byId.get(l.stopId)!); expect(m === 'tram' || m === 'underground').toBe(true); expect(byId.get(l.stopId)!.railNode).toBeUndefined(); }
    if (!out.some((l) => l.stopId === tram.id)) {
      const cam = at(city, tram.at, 5);
      const p = cam.toScreen(tram.at.x, tram.at.y);
      const box = { x0: p.x + stopLabelDx(false) - 2, y0: p.y - 8, x1: p.x + stopLabelDx(false) + meas(tram.name, false) + 2, y1: p.y + 8 };
      expect(out.some((l) => (l.text === tram.name && near(byId.get(l.stopId)!, tram)) || overlap(l.box, box))).toBe(true);
    }
  });

  it('bus names from zoom 6', () => {
    const bus = busiest('bus');
    const run = (z: number): StopLabel[] => placeStopLabels(city, at(city, bus.at, z), z, 'bus', busMeas, new Placed(), new NameLog());
    expect(run(5)).toEqual([]);
    const out = run(6);
    expect(out.length).toBeGreaterThan(0);
    for (const l of out) { expect(sm(byId.get(l.stopId)!)).toBe('bus'); expect(l.colour).toBe(busColour); expect(l.bus).toBe(true); }
  });

  it('bus names only take free space', () => {
    const bus = busiest('bus');
    const placed = new Placed();
    placed.add({ x0: -1000, y0: -1000, x1: 3000, y1: 3000 });
    expect(placeStopLabels(city, at(city, bus.at, 6), 6, 'bus', busMeas, placed, new NameLog())).toEqual([]);
  });

  it('no repeats within 150 m', () => {
    const bus = busiest('bus');
    const cam = at(city, bus.at, 6);
    const log = new NameLog();
    for (const n of city.rail.nodes) if (n.station) log.add(n.station.name, n);
    const placed = new Placed();
    const out = [...placeStopLabels(city, cam, 6, 'rapid', rapidMeas, placed, log), ...placeStopLabels(city, cam, 6, 'bus', busMeas, placed, log)];
    expect(out.length).toBeGreaterThan(0);
    out.forEach((l, i) => {
      const s = byId.get(l.stopId)!;
      for (const n of city.rail.nodes) if (n.station?.name === l.text) expect(Math.hypot(n.x - s.at.x, n.y - s.at.y)).toBeGreaterThan(150);
      for (const o of out.slice(0, i)) if (o.text === l.text) expect(near(byId.get(o.stopId)!, s)).toBe(false);
    });
  });

  it('a station name also counts as shown under its base name', () => {
    const log = new NameLog();
    const stn = { x: 1000, y: 1000 };
    log.addStation('Finfield Station', stn);
    log.addStation('Marlow Central', stn);
    expect(log.near('Finfield Station', stn, 150)).toBe(true);
    expect(log.near('Finfield', { x: 1073, y: 1000 }, 150)).toBe(true);
    expect(log.near('Marlow', { x: 1073, y: 1000 }, 150)).toBe(true);
    expect(log.near('Finfield', { x: 1300, y: 1000 }, 150)).toBe(false);
    const stops: TransitStop[] = [{ id: 'u1', name: 'Finfield', at: { x: 3073, y: 3000 }, routeIds: ['r1'] } as unknown as TransitStop];
    const fake = { size: 6000, plots: [], transit: { stops, routes: [{ id: 'r1', mode: 'tram', colour: '#000', stopIds: ['u1'] }] } } as unknown as City;
    const cam = mkCam(fake); cam.flyTo({ x: 3000, y: 3000 }, 6000 / (256 * 2 ** 6));
    const l2 = new NameLog(); l2.addStation('Finfield Station', { x: 3000, y: 3000 });
    expect(placeStopLabels(fake, cam, 6, 'rapid', rapidMeas, new Placed(), l2)).toEqual([]);
    expect(placeStopLabels(fake, cam, 6, 'rapid', rapidMeas, new Placed(), new NameLog()).length).toBe(1);
  });

  it('of two clashing labels, the stop on more routes wins even when its id sorts later', () => {
    const stops = [
      { id: 'a', name: 'Quiet Lane', at: { x: 3000, y: 3000 }, routeIds: ['r1'] },
      { id: 'z', name: 'Busy Cross', at: { x: 3000, y: 3005 }, routeIds: ['r1', 'r2'] },
    ] as unknown as TransitStop[];
    const routes = [{ id: 'r1', mode: 'tram', colour: '#000', stopIds: ['a', 'z'] }, { id: 'r2', mode: 'tram', colour: '#000', stopIds: ['z'] }];
    const fake = { size: 6000, plots: [], transit: { stops, routes } } as unknown as City;
    const cam = mkCam(fake); cam.flyTo({ x: 3000, y: 3000 }, 6000 / (256 * 2 ** 6));
    const out = placeStopLabels(fake, cam, 6, 'rapid', rapidMeas, new Placed(), new NameLog());
    expect(out.map((l) => l.stopId)).toEqual(['z']);
  });

  it('a label wholly off screen never hides a same-named stop on screen', () => {
    const mk = (id: string): TransitStop => ({ id, name: 'Goldfinch Road', at: { x: 0, y: 0 }, routeIds: ['r1'] }) as unknown as TransitStop;
    const stops = [mk('a'), mk('b')];
    const fake = { size: 6000, plots: [], transit: { stops, routes: [{ id: 'r1', mode: 'tram', colour: '#000', stopIds: ['a', 'b'] }] } } as unknown as City;
    const cam = mkCam(fake); cam.flyTo({ x: 3000, y: 3000 }, 6000 / (256 * 2 ** 6));
    const off = cam.toWorld(cam.w + 20, 400), on = cam.toWorld(cam.w - 60, 400);
    stops[0].at = { x: off.x, y: off.y }; // 'a' sorts first, so it would hide 'b'
    stops[1].at = { x: on.x, y: on.y };
    expect(Math.hypot(off.x - on.x, off.y - on.y)).toBeLessThan(150);
    const out = placeStopLabels(fake, cam, 6, 'rapid', rapidMeas, new Placed(), new NameLog());
    expect(out.map((l) => l.stopId)).toEqual(['b']);
  });

  it('labels never overlap and are in view', () => {
    const cam = at(city, busiest('bus').at, 6);
    const placed = new Placed();
    const log = new NameLog();
    const out = [...placeStopLabels(city, cam, 6, 'rapid', rapidMeas, placed, log), ...placeStopLabels(city, cam, 6, 'bus', busMeas, placed, log)];
    expect(out.length).toBeGreaterThan(0);
    out.forEach((l, i) => {
      for (const o of out.slice(0, i)) expect(overlap(l.box, o.box)).toBe(false);
      const s = byId.get(l.stopId)!, p = cam.toScreen(s.at.x, s.at.y);
      expect(p.x).toBeGreaterThanOrEqual(-40); expect(p.x).toBeLessThanOrEqual(cam.w + 40);
      expect(p.y).toBeGreaterThanOrEqual(-40); expect(p.y).toBeLessThanOrEqual(cam.h + 40);
    });
  });

  it('busiest stop first', () => {
    for (const which of ['rapid', 'bus'] as const) {
      const bus = which === 'bus';
      const cam = at(city, busiest(bus ? 'bus' : 'tram').at, 6);
      const out = placeStopLabels(city, cam, 6, which, (t: string) => meas(t, which === 'bus'), new Placed(), new NameLog());
      const placedIds = new Set(out.map((l) => l.stopId));
      const rank = (a: TransitStop, b: TransitStop): number => b.routeIds.length - a.routeIds.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const dx = stopLabelDx(bus);
      for (const c of t.stops) {
        if (placedIds.has(c.id) || c.railNode !== undefined) continue;
        const m = sm(c);
        if ((m === 'bus') !== bus) continue;
        const p = cam.toScreen(c.at.x, c.at.y);
        if (p.x < -40 || p.x > cam.w + 40 || p.y < -40 || p.y > cam.h + 40) continue;
        const box = { x0: p.x + dx - 2, y0: p.y - 8, x1: p.x + dx + meas(c.name, bus) + 2, y1: p.y + 8 };
        const earlier = out.filter((l) => rank(byId.get(l.stopId)!, c) < 0);
        if (!out.some((l) => byId.get(l.stopId)!.routeIds.length < c.routeIds.length && overlap(l.box, box))) continue;
        const blocked = earlier.some((l) => overlap(l.box, box) || (l.text === c.name && near(byId.get(l.stopId)!, c)));
        expect(blocked).toBe(true);
      }
      out.slice(1).forEach((l, i) => expect(rank(byId.get(out[i].stopId)!, byId.get(l.stopId)!)).toBeLessThan(0));
      expect(out.length).toBeGreaterThan(0);
    }
  });

  /** A stub canvas context that records the text drawn, with the font in force. */
  function recorder(): { ctx: CanvasRenderingContext2D; drawn: { text: string; font: string }[] } {
    const drawn: { text: string; font: string }[] = [];
    const st: Record<string, unknown> = {};
    const ctx = new Proxy(st, {
      get: (o, k: string) => {
        if (k === 'measureText') return (txt: string) => ({ width: txt.length * 6 });
        if (k === 'fillText') return (txt: string) => { drawn.push({ text: txt, font: String(o.font) }); };
        return k in o ? o[k] : () => undefined;
      },
      set: (o, k: string, v) => { o[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, drawn };
  }
  const streetNames = (drawn: { text: string; font: string }[]): string[] =>
    drawn.filter((d) => /(^|\s)(12|10\.5)px/.test(d.font)).map((d) => d.text).sort();

  it('bus stops never displace a street name', () => {
    const cam = at(city, busiest('bus').at, 6);
    const a = recorder();
    drawLabels(a.ctx, city, cam);
    const bare: City = { ...city, transit: { ...t, routes: t.routes.filter((r) => r.mode !== 'bus'), stops: t.stops.filter((s) => sm(s) !== 'bus') } };
    const b = recorder();
    drawLabels(b.ctx, bare, cam);
    expect(streetNames(a.drawn).length).toBeGreaterThan(0);
    expect(streetNames(a.drawn)).toEqual(streetNames(b.drawn));
  });

  it('drawLabels returns the stop names drawn', () => {
    const r = recorder();
    const names = drawLabels(r.ctx, city, at(city, busiest('bus').at, 6));
    expect(names.length).toBeGreaterThan(0);
    const texts = new Set(r.drawn.map((d) => d.text));
    for (const n of names) expect(texts.has(n)).toBe(true);
  });

  it('placement is fast at full size', () => {
    const big = generateCity(1, { size: 15000 });
    const cam = at(big, big.centre, 6);
    let best = Infinity;
    for (let round = 0; round < 3; round++) {
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) placeStopLabels(big, cam, 6, 'bus', busMeas, new Placed(), new NameLog());
      best = Math.min(best, (performance.now() - t0) / 20);
    }
    expect(best).toBeLessThanOrEqual(5);
  }, 120_000);
});

describe('university names', () => {
  const city = generateCity(1, { size: 6000 });
  /** A stub canvas context that records each text drawn with its font and screen position (6 px a character). */
  function tracker(): { ctx: CanvasRenderingContext2D; drawn: { text: string; font: string; x: number; y: number }[] } {
    const drawn: { text: string; font: string; x: number; y: number }[] = [];
    const st: Record<string, unknown> = {};
    let tx = 0, ty = 0;
    const stack: [number, number][] = [];
    const ctx = new Proxy(st, {
      get: (o, k: string) => {
        if (k === 'measureText') return (txt: string) => ({ width: txt.length * 6 });
        if (k === 'fillText') return (txt: string, x: number, y: number) => { drawn.push({ text: txt, font: String(o.font), x: tx + x, y: ty + y }); };
        if (k === 'save') return () => { stack.push([tx, ty]); };
        if (k === 'restore') return () => { [tx, ty] = stack.pop() ?? [0, 0]; };
        if (k === 'translate') return (x: number, y: number) => { tx += x; ty += y; };
        return k in o ? o[k] : () => undefined;
      },
      set: (o, k: string, v) => { o[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, drawn };
  }
  const at = (c: City, p: { x: number; y: number }, z: number): Camera => {
    const cam = new Camera(c.size);
    cam.resize(1280, 800);
    cam.flyTo(p, c.size / (256 * 2 ** z));
    return cam;
  };
  const isUni = (d: { font: string }): boolean => d.font.startsWith('italic 600 12px');

  it('drawn at zoom 4-7 when the core is in view, not at 3 or 8', () => {
    expect(UNI_LABEL_MIN_Z).toBe(4);
    expect(UNI_LABEL_MAX_Z).toBe(7);
    expect(city.universities.length).toBeGreaterThan(0);
    for (const u of city.universities) {
      for (let z = 3; z <= 8; z++) {
        const cam = at(city, u.cores[0].at, z);
        expect(cam.zoomLevel()).toBe(z);
        const r = tracker();
        drawLabels(r.ctx, city, cam);
        const hit = r.drawn.filter((d) => isUni(d) && d.text === u.name);
        expect(hit.length, `${u.name} at z${z}`).toBe(z >= 4 && z <= 7 ? 1 : 0);
        if (hit.length) {
          const s = cam.toScreen(u.cores[0].at.x, u.cores[0].at.y);
          expect(Math.hypot(hit[0].x - s.x, hit[0].y - s.y)).toBeLessThan(1);
        }
      }
      // out of view: not drawn
      const far = { x: u.cores[0].at.x < city.size / 2 ? city.size - 200 : 200, y: u.cores[0].at.y };
      const r = tracker();
      drawLabels(r.ctx, city, at(city, far, 5));
      expect(r.drawn.some((d) => isUni(d) && d.text === u.name)).toBe(false);
    }
  });

  it('never overlapping a district name', () => {
    const u = city.universities[0];
    type D = { text: string; font: string; x: number; y: number };
    const box = (d: D, h: number) => ({ x0: d.x - (d.text.length * 6) / 2, x1: d.x + (d.text.length * 6) / 2, y0: d.y - h / 2, y1: d.y + h / 2 });
    const overlap = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    const districts = new Set(city.districts.map((d) => d.name.toUpperCase()));
    let both = 0;
    for (const p of [u.cores[0].at, ...city.districts.map((d) => d.polygon[0])]) {
      const r = tracker();
      drawLabels(r.ctx, city, at(city, p, 4));
      const ds = r.drawn.filter((d) => districts.has(d.text));
      const us = r.drawn.filter(isUni);
      if (ds.length && us.length) both++;
      for (const l of us) for (const d of ds) expect(overlap(box(l, 12), box(d, 13))).toBe(false);
    }
    expect(both).toBeGreaterThan(0);
    // a district whose name sits on the core keeps it; the university name gives way
    const c = u.cores[0].at;
    const sq = [{ x: c.x - 50, y: c.y - 50 }, { x: c.x + 50, y: c.y - 50 }, { x: c.x + 50, y: c.y + 50 }, { x: c.x - 50, y: c.y + 50 }];
    const crowded: City = { ...city, districts: [{ ...city.districts[0], name: 'Crowded', polygon: sq }, ...city.districts.slice(1)] };
    const r = tracker();
    drawLabels(r.ctx, crowded, at(crowded, c, 4));
    expect(r.drawn.some((d) => d.text === 'CROWDED')).toBe(true);
    expect(r.drawn.some((d) => isUni(d) && d.text === u.name)).toBe(false);
  });
});

describe('underground station markers and names stand at the entrances', () => {
  const c = generateCity(4, { size: 4000 });
  const nodes = c.rail.nodes.filter((n) => n.station?.underground);

  const record = () => {
    const arcs: [number, number, number][] = [], texts: { t: string; x: number; y: number }[] = [], dashes: number[][] = [], rects: number[][] = [];
    const st: Record<string, unknown> = {};
    let origin = [0, 0];
    const ctx = new Proxy(st, {
      get: (o, k: string) => {
        if (k === 'measureText') return (s: string) => ({ width: s.length * 6 });
        if (k === 'translate') return (x: number, y: number) => { origin = [x, y]; };
        if (k === 'fillText') return (t: string) => { texts.push({ t, x: origin[0], y: origin[1] }); };
        if (k === 'arc') return (x: number, y: number, r: number) => { arcs.push([x, y, r]); };
        if (k === 'setLineDash') return (d: number[]) => { if (d.length) dashes.push(d); };
        if (k === 'fillRect') return (...a: number[]) => { rects.push(a); };
        return k in o ? o[k] : () => undefined;
      },
      set: (o, k: string, v) => { o[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, arcs, texts, dashes, rects };
  };

  it('a low-level station: ring and name at the door, no dashed line or second glyph', () => {
    expect(nodes.length).toBeGreaterThan(0);
    for (const n of nodes) {
      const at = entranceOf(c, `r${n.id}`)!.at;
      const cam = new Camera(c.size);
      cam.resize(1280, 800);
      cam.flyTo(at, c.size / (256 * 2 ** 6));
      const r = record();
      drawLabels(r.ctx, { ...c, transit: null }, cam);
      const q = cam.toScreen(at.x, at.y);
      expect(r.arcs.some(([x, y, rad]) => rad === STATION_R_PX && Math.hypot(x - q.x, y - q.y) < 0.01), n.station!.name).toBe(true);
      const p = cam.toScreen(n.x, n.y);
      if (Math.hypot(p.x - q.x, p.y - q.y) > 1) expect(r.arcs.some(([x, y]) => Math.hypot(x - p.x, y - p.y) < 0.01)).toBe(false);
      const label = r.texts.find((t) => t.t === n.station!.name);
      expect(label, n.station!.name).toBeTruthy();
      expect(Math.hypot(label!.x - (q.x + STATION_R_PX + 4), label!.y - q.y)).toBeLessThan(0.01);
      expect(r.dashes).toEqual([]);
      expect(r.rects).toEqual([]);
    }
  });

  it('the selected station\'s name stands clear of the selection ring, for every kind of station', () => {
    const clear = SELECT_R_PX + 4;
    const view = (p: { x: number; y: number }) => {
      const cam = new Camera(c.size);
      cam.resize(1280, 800);
      cam.flyTo(p, c.size / (256 * 2 ** 6));
      return cam;
    };
    // a rail station (drawn with the rail nodes)
    const n = nodes[0], at = entranceOf(c, `r${n.id}`)!.at;
    const cam = view(at), q = cam.toScreen(at.x, at.y);
    for (const [selected, dx] of [[at, clear], [undefined, STATION_R_PX + 4], [{ x: at.x + 50, y: at.y }, STATION_R_PX + 4]] as const) {
      const r = record();
      drawLabels(r.ctx, { ...c, transit: null }, cam, selected);
      const label = r.texts.find((t) => t.t === n.station!.name)!;
      expect(label.x - q.x).toBeCloseTo(dx, 6);
    }
    // subway, tram and bus stops
    for (const mode of ['underground', 'tram', 'bus'] as const) {
      const all = c.transit!.stops.filter((s) => s.railNode === undefined && stopMode(c.transit!, s) === mode);
      if (mode !== 'tram') expect(all.length).toBeGreaterThan(0);
      let seen = false;
      for (const s of all) {
        const p = entranceOf(c, s.id)?.at ?? s.at;
        const which = mode === 'bus' ? 'bus' : 'rapid';
        const l = placeStopLabels(c, view(p), 6, which, (t) => t.length * 6, new Placed(), new NameLog(), p).find((x) => x.stopId === s.id);
        if (!l) continue;
        expect(l.x - view(p).toScreen(p.x, p.y).x, mode).toBeCloseTo(clear, 6);
        seen = true;
        break;
      }
      expect(seen || all.length === 0, mode).toBe(true);
    }
  });

  it('a subway stop is named beside its door', () => {
    const s = c.transit!.stops.find((x) => x.id.startsWith('u'))!;
    const at = entranceOf(c, s.id)!.at;
    const cam = new Camera(c.size);
    cam.resize(1280, 800);
    cam.flyTo(at, c.size / (256 * 2 ** 6));
    const l = placeStopLabels(c, cam, 6, 'rapid', (t) => t.length * 6, new Placed(), new NameLog()).find((x) => x.stopId === s.id)!;
    const q = cam.toScreen(at.x, at.y);
    expect(l).toBeTruthy();
    expect(Math.hypot(l.x - (q.x + stopLabelDx(false)), l.y - q.y)).toBeLessThan(0.01);
  });
});
