import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { nameRivers } from '../../src/gen/names';
import { Camera } from '../../src/map/camera';
import { placeWaterLabels, Placed, RIVER_MIN_Z, TRIBUTARY_MIN_Z } from '../../src/map/labels';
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
