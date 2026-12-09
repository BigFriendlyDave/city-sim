import type { Camera } from './camera';
import { bbox, dist, pointAtChainage, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import { COLORS, STATION_MIN_Z, STATION_NAME_MIN_Z, STATION_R_PX, UNDERGROUND_MIN_Z } from './style';
import { stationEntrance } from './picking';
import type { City, District, Plot, RailNode, Street, WaterBody } from '../model/types';

/** Label visibility by zoom level (Camera.zoomLevel). */
export const DISTRICT_MAX_Z = 4;
export const MAIN_MIN_Z = 3;
export const LOCAL_MIN_Z = 5;
export const NUMBER_MIN_Z = 8;
/** Zoom levels from which the main river and the tributaries are named. */
export const RIVER_MIN_Z = 2;
export const TRIBUTARY_MIN_Z = 2;
/**
 * Water names: candidate anchors every WATER_LABEL_STEP of chainage; the first free one in view is
 * used, then the next repeat waits at least WATER_LABEL_GAP (m) or WATER_LABEL_GAP_WIDTHS label
 * widths on screen, whichever is longer. WATER_LABEL_HALF is half the span read for the heading (m).
 */
const WATER_LABEL_STEP = 350;
const WATER_LABEL_GAP = 2500;
const WATER_LABEL_GAP_WIDTHS = 3;
const WATER_LABEL_HALF = 80;

const MAX_NUMBERS = 1500;
const STRAIGHT_COS = 0.966; // ~15 degrees from the run's first direction
const FONT = 'system-ui, sans-serif';

/** Area-weighted polygon centroid (falls back to the vertex mean for degenerate polygons). */
export function districtCentroid(d: District): Vec2 {
  const p = d.polygon;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const w = p[j].x * p[i].y - p[i].x * p[j].y;
    a += w;
    cx += (p[j].x + p[i].x) * w;
    cy += (p[j].y + p[i].y) * w;
  }
  if (Math.abs(a) < 1e-9) {
    let x = 0, y = 0;
    for (const v of p) { x += v.x; y += v.y; }
    return { x: x / (p.length || 1), y: y / (p.length || 1) };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

interface StreetAnchor { street: Street; x: number; y: number; angle: number; runLen: number; main: boolean }
interface DistrictAnchor { name: string; x: number; y: number }
interface WaterAnchor { name: string; x: number; y: number; angle: number; minZ: number; s: number }
interface LabelData {
  districts: DistrictAnchor[];
  streets: SpatialGrid<StreetAnchor>;
  streetIndex: Map<string, Street>;
  plots: SpatialGrid<Plot> | null;
  anchors: Map<Plot, [number, number]>;
}

/** Longest near-straight run of a polyline: start/end chainage and heading. */
function longestRun(line: Vec2[]): { s0: number; s1: number } | null {
  const n = line.length;
  if (n < 2) return null;
  let best = { s0: 0, s1: 0 };
  let acc = 0, runStartS = 0, dx = 0, dy = 0;
  let begun = false;
  for (let i = 1; i < n; i++) {
    const l = dist(line[i - 1], line[i]);
    if (l === 0) continue;
    const ux = (line[i].x - line[i - 1].x) / l, uy = (line[i].y - line[i - 1].y) / l;
    if (!begun) { begun = true; runStartS = acc; dx = ux; dy = uy; }
    else if (ux * dx + uy * dy < STRAIGHT_COS) {
      if (acc - runStartS > best.s1 - best.s0) best = { s0: runStartS, s1: acc };
      runStartS = acc; dx = ux; dy = uy;
    }
    acc += l;
  }
  if (begun && acc - runStartS > best.s1 - best.s0) best = { s0: runStartS, s1: acc };
  return best.s1 > best.s0 ? best : null;
}

/** Candidate label anchors along each named river and tributary (longest body first), heading never upside down. */
function waterAnchors(water: WaterBody[]): WaterAnchor[][] {
  const bodies = water.filter((wb) => wb.name && wb.centreline.length >= 2 && (wb.kind === 'river' || wb.kind === 'tributary'))
    .map((wb) => ({ wb, L: polylineLength(wb.centreline) }))
    .sort((p, q) => q.L - p.L || (p.wb.id < q.wb.id ? -1 : p.wb.id > q.wb.id ? 1 : 0));
  return bodies.map(({ wb, L }) => {
    const out: WaterAnchor[] = [];
    const n = Math.max(1, Math.floor(L / WATER_LABEL_STEP));
    for (let k = 0; k < n; k++) {
      const s = (L * (k + 0.5)) / n;
      const pt = pointAtChainage(wb.centreline, s).pt;
      const a = pointAtChainage(wb.centreline, Math.max(0, s - WATER_LABEL_HALF)).pt, b = pointAtChainage(wb.centreline, Math.min(L, s + WATER_LABEL_HALF)).pt;
      let angle = Math.atan2(b.y - a.y, b.x - a.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle <= -Math.PI / 2) angle += Math.PI;
      out.push({ name: wb.name!, x: pt.x, y: pt.y, angle, minZ: wb.kind === 'river' ? RIVER_MIN_Z : TRIBUTARY_MIN_Z, s });
    }
    return out;
  });
}

const waterCache = new WeakMap<WaterBody[], WaterAnchor[][]>();

export interface WaterLabel { name: string; x: number; y: number; angle: number; box: Box }

/**
 * Places water names for the current view, before any other label claims space: for each body
 * (longest first) the first free in-view candidate, then the next repeat at least the gap further
 * along. `measure` gives a name's width in px at the water font.
 */
export function placeWaterLabels(water: WaterBody[], cam: Camera, z: number, measure: (text: string) => number, placed: Placed): WaterLabel[] {
  let bodies = waterCache.get(water);
  if (!bodies) { bodies = waterAnchors(water); waterCache.set(water, bodies); }
  const out: WaterLabel[] = [];
  for (const cands of bodies) {
    let next = -Infinity;
    for (const a of cands) {
      if (z < a.minZ || a.s < next) continue;
      const s = cam.toScreen(a.x, a.y);
      const w = measure(a.name);
      const c = Math.abs(Math.cos(a.angle)), sn = Math.abs(Math.sin(a.angle));
      const hw = (w * c + 13 * sn) / 2 + 2, hh = (w * sn + 13 * c) / 2 + 2;
      const box = { x0: s.x - hw, y0: s.y - hh, x1: s.x + hw, y1: s.y + hh };
      if (box.x0 < 0 || box.y0 < 0 || box.x1 > cam.w || box.y1 > cam.h || !placed.free(box)) continue;
      placed.add(box);
      out.push({ name: a.name, x: s.x, y: s.y, angle: a.angle, box });
      next = a.s + Math.max(WATER_LABEL_GAP, WATER_LABEL_GAP_WIDTHS * w * cam.mpp);
    }
  }
  return out;
}

const cache = new WeakMap<City, LabelData>();

function dataFor(city: City): LabelData {
  let d = cache.get(city);
  if (d) return d;
  const streets = new SpatialGrid<StreetAnchor>(city.size, 250);
  const streetIndex = new Map<string, Street>();
  for (const s of city.streets) {
    streetIndex.set(s.id, s);
    const run = longestRun(s.line);
    if (!run) continue;
    const mid = (run.s0 + run.s1) / 2;
    const { pt } = pointAtChainage(s.line, mid);
    const a = pointAtChainage(s.line, run.s0).pt, b = pointAtChainage(s.line, run.s1).pt;
    let angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (angle > Math.PI / 2) angle -= Math.PI;
    else if (angle <= -Math.PI / 2) angle += Math.PI;
    const anchor: StreetAnchor = { street: s, x: pt.x, y: pt.y, angle, runLen: run.s1 - run.s0, main: s.cls === 'main' || s.cls === 'motorway' };
    streets.insert(anchor, { minX: pt.x, minY: pt.y, maxX: pt.x, maxY: pt.y });
  }
  const districts = city.districts.map((dd) => ({ name: dd.name, ...districtCentroid(dd) }));
  d = { districts, streets, streetIndex, plots: null, anchors: new Map() };
  cache.set(city, d);
  return d;
}

/** Marker for one station: surface = filled disc, underground = ring plus a square entrance glyph at street level. */
function drawStationMarker(ctx: CanvasRenderingContext2D, cam: Camera, n: RailNode, entrance: Vec2 | null): void {
  const s = cam.toScreen(n.x, n.y);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(s.x, s.y, STATION_R_PX, 0, Math.PI * 2);
  if (n.station!.underground) {
    ctx.fillStyle = COLORS.stationFill;
    ctx.strokeStyle = COLORS.station;
    ctx.fill();
    ctx.stroke();
    if (entrance) {
      const e = cam.toScreen(entrance.x, entrance.y);
      ctx.setLineDash([3, 2]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(e.x, e.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.station;
      ctx.strokeStyle = COLORS.stationFill;
      ctx.lineWidth = 1.5;
      ctx.fillRect(e.x - 4, e.y - 4, 8, 8);
      ctx.strokeRect(e.x - 4, e.y - 4, 8, 8);
      ctx.fillStyle = COLORS.stationFill;
      ctx.beginPath();
      ctx.moveTo(e.x - 2, e.y - 1.5);
      ctx.lineTo(e.x + 2, e.y - 1.5);
      ctx.lineTo(e.x, e.y + 1.5);
      ctx.fill();
    }
  } else {
    ctx.fillStyle = COLORS.station;
    ctx.strokeStyle = COLORS.stationFill;
    ctx.fill();
    ctx.stroke();
  }
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Screen boxes already taken by labels. */
export class Placed {
  private readonly boxes: Box[] = [];
  free(b: Box): boolean {
    for (const o of this.boxes) if (overlaps(b, o)) return false;
    return true;
  }
  add(b: Box): void { this.boxes.push(b); }
}

const widths = new Map<string, number>();
function textWidth(ctx: CanvasRenderingContext2D, text: string): number {
  const k = ctx.font + '|' + text;
  let w = widths.get(k);
  if (w === undefined) {
    if (widths.size > 20000) widths.clear();
    w = ctx.measureText(text).width;
    widths.set(k, w);
  }
  return w;
}

function halo(ctx: CanvasRenderingContext2D, text: string, color: string): void {
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.strokeText(text, 0, 0);
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
}

function frontageAnchor(data: LabelData, p: Plot): [number, number] {
  let a = data.anchors.get(p);
  if (a) return a;
  let cx = 0, cy = 0;
  for (const v of p.footprint) { cx += v.x; cy += v.y; }
  cx /= p.footprint.length; cy /= p.footprint.length;
  const st = data.streetIndex.get(p.streetId);
  if (st && st.line.length > 0) {
    // pull the anchor from the plot centre towards its frontage on the street
    const f = pointAtChainage(st.line, (p.s0 + p.s1) / 2).pt;
    cx += (f.x - cx) * 0.4;
    cy += (f.y - cy) * 0.4;
  }
  a = [cx, cy];
  if (data.anchors.size > 60000) data.anchors.clear();
  data.anchors.set(p, a);
  return a;
}

/** Draws district names, street names and house numbers in screen space over the tiles. */
export function drawLabels(ctx: CanvasRenderingContext2D, city: City, cam: Camera): void {
  const z = cam.zoomLevel();
  const showDistricts = z <= DISTRICT_MAX_Z;
  const showMain = z >= MAIN_MIN_Z;
  const showLocal = z >= LOCAL_MIN_Z;
  const showNumbers = z >= NUMBER_MIN_Z;
  if (!showDistricts && !showMain && !showNumbers) return;
  const data = dataFor(city);
  const tl = cam.toWorld(-40, -40), br = cam.toWorld(cam.w + 40, cam.h + 40);
  const view = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
  const placed = new Placed();
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  // Water names first: a river is named wherever it runs, districts fit around it.
  if (z >= Math.min(RIVER_MIN_Z, TRIBUTARY_MIN_Z)) {
    ctx.font = `italic 13px ${FONT}`;
    for (const l of placeWaterLabels(city.water, cam, z, (t) => textWidth(ctx, t), placed)) {
      ctx.save();
      ctx.translate(l.x, l.y);
      ctx.rotate(l.angle);
      halo(ctx, l.name, COLORS.waterText);
      ctx.restore();
    }
  }

  if (showDistricts) {
    ctx.font = `600 ${z <= 2 ? 15 : 13}px ${FONT}`;
    for (const d of data.districts) {
      if (d.x < view.minX || d.x > view.maxX || d.y < view.minY || d.y > view.maxY) continue;
      const s = cam.toScreen(d.x, d.y);
      const text = d.name.toUpperCase();
      const w = textWidth(ctx, text);
      const box = { x0: s.x - w / 2 - 4, y0: s.y - 9, x1: s.x + w / 2 + 4, y1: s.y + 9 };
      if (!placed.free(box)) continue;
      placed.add(box);
      ctx.save();
      ctx.translate(s.x, s.y);
      halo(ctx, text, '#4a5a6e');
      ctx.restore();
    }
  }

  if (z >= STATION_MIN_Z) {
    const stations = city.rail.nodes.filter((n) => n.station && z >= (n.station.underground ? UNDERGROUND_MIN_Z : STATION_MIN_Z)
      && n.x >= view.minX && n.x <= view.maxX && n.y >= view.minY && n.y <= view.maxY);
    ctx.font = `600 11px ${FONT}`;
    ctx.textAlign = 'left';
    for (const n of stations) {
      const ent = n.station!.underground ? stationEntrance(city, n) : null;
      drawStationMarker(ctx, cam, n, ent);
      if (z < STATION_NAME_MIN_Z) continue;
      const s = cam.toScreen(n.x, n.y);
      const w = textWidth(ctx, n.station!.name);
      const box = { x0: s.x + STATION_R_PX + 2, y0: s.y - 8, x1: s.x + STATION_R_PX + 6 + w, y1: s.y + 8 };
      if (!placed.free(box)) continue;
      placed.add(box);
      ctx.save();
      ctx.translate(s.x + STATION_R_PX + 4, s.y);
      halo(ctx, n.station!.name, COLORS.stationText);
      ctx.restore();
    }
    ctx.textAlign = 'center';
  }

  if (showMain) {
    const cands = data.streets.query(view).filter((a) => (a.main ? showMain : showLocal));
    cands.sort((a, b) => (a.main === b.main ? 0 : a.main ? -1 : 1) || b.runLen - a.runLen || (a.street.id < b.street.id ? -1 : a.street.id > b.street.id ? 1 : 0));
    for (const a of cands) {
      const px = a.main ? 12 : 10.5;
      ctx.font = `${a.main ? '600 ' : ''}${px}px ${FONT}`;
      const text = a.street.name;
      const w = textWidth(ctx, text);
      if (w + 10 > a.runLen / cam.mpp) continue;
      const s = cam.toScreen(a.x, a.y);
      const c = Math.abs(Math.cos(a.angle)), sn = Math.abs(Math.sin(a.angle));
      const hw = (w * c + px * sn) / 2 + 2, hh = (w * sn + px * c) / 2 + 2;
      const box = { x0: s.x - hw, y0: s.y - hh, x1: s.x + hw, y1: s.y + hh };
      if (box.x1 < 0 || box.y1 < 0 || box.x0 > cam.w || box.y0 > cam.h) continue;
      if (!placed.free(box)) continue;
      placed.add(box);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(a.angle);
      halo(ctx, text, a.main ? '#3b3b3b' : '#555');
      ctx.restore();
    }
  }

  if (showNumbers) {
    if (!data.plots) {
      data.plots = new SpatialGrid<Plot>(city.size, 200);
      for (const p of city.plots) if (p.address.number !== undefined) data.plots.insert(p, bbox(p.footprint));
    }
    const px = z >= 9 ? 11 : 9;
    ctx.font = `${px}px ${FONT}`;
    const numPlaced = new Placed();
    let n = 0;
    for (const p of data.plots.query(view)) {
      if (n >= MAX_NUMBERS) break;
      const a = p.address;
      const text = a.numberTo !== undefined ? `${a.number}–${a.numberTo}` : `${a.number}`;
      const w = textWidth(ctx, text);
      if ((p.s1 - p.s0) / cam.mpp < w) continue;
      const [wx, wy] = frontageAnchor(data, p);
      const s = cam.toScreen(wx, wy);
      if (s.x < -20 || s.y < -20 || s.x > cam.w + 20 || s.y > cam.h + 20) continue;
      const box = { x0: s.x - w / 2 - 1, y0: s.y - px / 2 - 1, x1: s.x + w / 2 + 1, y1: s.y + px / 2 + 1 };
      if (!numPlaced.free(box)) continue;
      numPlaced.add(box);
      n++;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.strokeText(text, 0, 0);
      ctx.fillStyle = '#2d2d2d';
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}
