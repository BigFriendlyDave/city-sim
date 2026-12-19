import type { Camera } from './camera';
import { bbox, dist, pointAtChainage, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import { BUS_STOP_R, BUS_STOP_RING, COLORS, STATION_MIN_Z, STATION_NAME_MIN_Z, STATION_R_PX, UNDERGROUND_MIN_Z } from './style';
import { stopMode } from './search';
import { stationEntrance } from './picking';
import type { City, District, Plot, RailNode, Street, TransitNetwork, TransitStop, WaterBody } from '../model/types';

/** Label visibility by zoom level (Camera.zoomLevel). */
export const DISTRICT_MAX_Z = 4;
export const MAIN_MIN_Z = 3;
export const LOCAL_MIN_Z = 5;
export const NUMBER_MIN_Z = 8;
/** Zoom levels from which the main river and the tributaries are named. */
export const RIVER_MIN_Z = 2;
export const TRIBUTARY_MIN_Z = 2;
/**
 * Water names: candidate anchors every WATER_LABEL_STEP of chainage (at least WATER_LABEL_MIN_CANDS on a
 * line); the first free one in view is used, then the next repeat waits at least WATER_LABEL_GAP (m) or
 * WATER_LABEL_GAP_WIDTHS label widths on screen, whichever is longer. A label's angle is the chord across
 * its own length; the centreline is sampled every WATER_LABEL_SAMPLE (m, at least 8 samples), and at every
 * vertex, to keep it within half the font height (plus the water's half-width) of the text axis; see
 * fitWaterLabel.
 */
const WATER_LABEL_STEP = 100;
const WATER_LABEL_MIN_CANDS = 40;
const WATER_LABEL_GAP = 2500;
const WATER_LABEL_GAP_WIDTHS = 3;
const WATER_LABEL_SPAN = 1.05;
const WATER_LABEL_MAX_ARC = 2;
const WATER_LABEL_SAMPLE = 50;
export const WATER_FONT_PX = 13;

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
interface LabelData {
  districts: DistrictAnchor[];
  streets: SpatialGrid<StreetAnchor>;
  streetIndex: Map<string, Street>;
  plots: SpatialGrid<Plot> | null;
  anchors: Map<Plot, [number, number]>;
  /** Rail nodes that are stations, in node order. */
  stations: RailNode[];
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

/** A named river or tributary, longest first: cumulative chainage, and candidate label centres every WATER_LABEL_STEP. */
interface WaterLine { name: string; line: Vec2[]; width: number[]; cum: number[]; L: number; minZ: number; cands: number[] }

function cumulativeOf(line: Vec2[]): number[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + dist(line[i - 1], line[i]));
  return cum;
}

/** The reach of a centreline (with its widths) between chainages s0 < s1. */
function reach(line: Vec2[], width: number[], cum: number[], s0: number, s1: number): { line: Vec2[]; width: number[] } {
  const at = (s: number): { p: Vec2; w: number } => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const l = cum[i] - cum[i - 1], t = l > 0 ? Math.max(0, Math.min(1, (s - cum[i - 1]) / l)) : 0;
    const w0 = width[i - 1] ?? 0, w1 = width[i] ?? w0;
    return { p: { x: line[i - 1].x + (line[i].x - line[i - 1].x) * t, y: line[i - 1].y + (line[i].y - line[i - 1].y) * t }, w: w0 + (w1 - w0) * t };
  };
  const a = at(s0), b = at(s1);
  const out = { line: [a.p], width: [a.w] };
  for (let i = 0; i < line.length; i++) if (cum[i] > s0 && cum[i] < s1) { out.line.push(line[i]); out.width.push(width[i] ?? a.w); }
  out.line.push(b.p); out.width.push(b.w);
  return out;
}

/**
 * The named water lines: rivers and tributaries; a Pittsburgh-like 'river' whose reach above the confluence has
 * its own name (`nameUpstream`, above chainage `splitS`) is two lines, each named for its reach.
 */
function waterLines(water: WaterBody[]): WaterLine[] {
  const lines: { id: string; name: string; line: Vec2[]; width: number[]; river: boolean }[] = [];
  for (const wb of water) {
    if (!wb.name || wb.centreline.length < 2 || (wb.kind !== 'river' && wb.kind !== 'tributary')) continue;
    const river = wb.kind === 'river';
    const cum = cumulativeOf(wb.centreline), L = cum[cum.length - 1];
    if (wb.nameUpstream && wb.splitS !== undefined && wb.splitS > 0 && wb.splitS < L) {
      lines.push({ id: `${wb.id}:up`, name: wb.nameUpstream, ...reach(wb.centreline, wb.width, cum, 0, wb.splitS), river });
      lines.push({ id: wb.id, name: wb.name, ...reach(wb.centreline, wb.width, cum, wb.splitS, L), river });
    } else lines.push({ id: wb.id, name: wb.name, line: wb.centreline, width: wb.width, river });
  }
  return lines
    .map((x) => { const cum = cumulativeOf(x.line); return { x, cum, L: cum[cum.length - 1] }; })
    .sort((p, q) => q.L - p.L || (p.x.id < q.x.id ? -1 : p.x.id > q.x.id ? 1 : 0))
    .map(({ x, cum, L }) => {
      // short lines (small maps' winding tributaries) get at least WATER_LABEL_MIN_CANDS candidates
      const n = Math.max(1, Math.floor(L / WATER_LABEL_STEP), WATER_LABEL_MIN_CANDS);
      const cands: number[] = [];
      for (let k = 0; k < n; k++) cands.push((L * (k + 0.5)) / n);
      return { name: x.name, line: x.line, width: x.width, cum, L, minZ: x.river ? RIVER_MIN_Z : TRIBUTARY_MIN_Z, cands };
    });
}

/** Point and water width (m) at chainage s (binary search on the cumulative chainage). */
function sampleWater(wl: WaterLine, s: number): { x: number; y: number; w: number } {
  const { line, width, cum } = wl;
  let lo = 0, hi = cum.length - 1;
  if (s <= 0) return { x: line[0].x, y: line[0].y, w: width[0] ?? 0 };
  if (s >= wl.L) return { x: line[hi].x, y: line[hi].y, w: width[hi] ?? width[width.length - 1] ?? 0 };
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const l = cum[hi] - cum[lo], t = l > 0 ? (s - cum[lo]) / l : 0;
  const w0 = width[lo] ?? 0, w1 = width[hi] ?? w0;
  return { x: line[lo].x + (line[hi].x - line[lo].x) * t, y: line[lo].y + (line[hi].y - line[lo].y) * t, w: w0 + (w1 - w0) * t };
}

/**
 * Where a straight label of length `lenM` (m) centred near chainage s fits the water line. The span
 * grows symmetrically in chainage from s until its chord is WATER_LABEL_SPAN times the label's
 * length (a meandering river needs more arc than the label is long); the chord is the text axis.
 * Every sample of the centreline over the span must lie within `tolM` (m) plus the water's
 * half-width of the axis; the axis may slide sideways to the middle of the band that allows. The
 * label sits at the chord's midpoint, slid with the axis. Null if the span runs off either end of
 * the line, needs more than WATER_LABEL_MAX_ARC times the label's length of arc (a tight bend), or
 * no sideways slide keeps all samples inside.
 */
function fitWaterLabel(wl: WaterLine, s: number, lenM: number, tolM: number): { x: number; y: number; angle: number } | null {
  const need = WATER_LABEL_SPAN * lenM;
  let d = lenM / 2, a = sampleWater(wl, s - d), b = sampleWater(wl, s + d);
  for (;;) {
    if (s - d < 0 || s + d > wl.L) return null;
    a = sampleWater(wl, s - d); b = sampleWater(wl, s + d);
    if (Math.hypot(b.x - a.x, b.y - a.y) >= need) break;
    d += WATER_LABEL_SAMPLE;
    if (2 * d > WATER_LABEL_MAX_ARC * lenM) return null;
  }
  const cl = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / cl, uy = (b.y - a.y) / cl;
  // feasible sideways slides: for each sample, |offset - slide| <= tol + half-width
  let lo = -Infinity, hi = Infinity;
  const keep = (p: { x: number; y: number; w: number }): boolean => {
    const off = (p.x - a.x) * uy - (p.y - a.y) * ux;
    const r = tolM + p.w / 2;
    if (off - r > lo) lo = off - r;
    if (off + r < hi) hi = off + r;
    return lo <= hi;
  };
  const steps = Math.max(8, Math.ceil((2 * d) / WATER_LABEL_SAMPLE));
  for (let k = 0; k <= steps; k++) if (!keep(sampleWater(wl, s - d + (2 * d * k) / steps))) return null;
  // and every centreline vertex over the span: a winding tributary's wiggles are shorter than the sample step
  for (let i = 0; i < wl.line.length; i++) {
    if (wl.cum[i] <= s - d || wl.cum[i] >= s + d) continue;
    if (!keep({ x: wl.line[i].x, y: wl.line[i].y, w: wl.width[i] ?? 0 })) return null;
  }
  const slide = (lo + hi) / 2;
  let angle = Math.atan2(uy, ux);
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle <= -Math.PI / 2) angle += Math.PI;
  // offset is measured along (uy, -ux)
  return { x: (a.x + b.x) / 2 + slide * uy, y: (a.y + b.y) / 2 - slide * ux, angle };
}

const waterCache = new WeakMap<WaterBody[], WaterLine[]>();

export interface WaterLabel { name: string; x: number; y: number; angle: number; box: Box; s: number }

/**
 * Places water names for the current view, before any other label claims space: for each body
 * (longest first) the first free candidate that follows the water closely over the label's length
 * and lies on the map and on the canvas, then the next repeat at least the gap further along.
 * `measure` gives a name's width in px at the water font.
 */
export function placeWaterLabels(water: WaterBody[], cam: Camera, z: number, measure: (text: string) => number, placed: Placed): WaterLabel[] {
  let bodies = waterCache.get(water);
  if (!bodies) { bodies = waterLines(water); waterCache.set(water, bodies); }
  const m0 = cam.toScreen(0, 0), m1 = cam.toScreen(cam.size, cam.size);
  const left = Math.max(0, m0.x), top = Math.max(0, m0.y), right = Math.min(cam.w, m1.x), bottom = Math.min(cam.h, m1.y);
  const out: WaterLabel[] = [];
  for (const wl of bodies) {
    if (z < wl.minZ) continue;
    const w = measure(wl.name);
    let next = -Infinity;
    for (const s of wl.cands) {
      if (s < next) continue;
      // cheap reject: the label's centre ends up within its own length of this point
      const q = sampleWater(wl, s), qs = cam.toScreen(q.x, q.y);
      if (qs.x < left - w || qs.x > right + w || qs.y < top - w || qs.y > bottom + w) continue;
      const fit = fitWaterLabel(wl, s, w * cam.mpp, (WATER_FONT_PX / 2) * cam.mpp);
      if (!fit) continue;
      const p = cam.toScreen(fit.x, fit.y);
      const c = Math.abs(Math.cos(fit.angle)), sn = Math.abs(Math.sin(fit.angle));
      const hw = (w * c + WATER_FONT_PX * sn) / 2 + 2, hh = (w * sn + WATER_FONT_PX * c) / 2 + 2;
      const box = { x0: p.x - hw, y0: p.y - hh, x1: p.x + hw, y1: p.y + hh };
      if (box.x0 < left || box.y0 < top || box.x1 > right || box.y1 > bottom || !placed.free(box)) continue;
      placed.add(box);
      out.push({ name: wl.name, x: p.x, y: p.y, angle: fit.angle, box, s });
      next = s + Math.max(WATER_LABEL_GAP, WATER_LABEL_GAP_WIDTHS * w * cam.mpp);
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
  d = { districts, streets, streetIndex, plots: null, anchors: new Map(), stations: city.rail.nodes.filter((n) => n.station) };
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

/** Zoom levels from which subway/tram stops and bus stops are named; stops repeating a name within STOP_REPEAT_M are not. */
export const STOP_NAME_MIN_Z = STATION_NAME_MIN_Z;
export const BUS_NAME_MIN_Z = 6;
export const STOP_REPEAT_M = 150;

/** Whether a label box touches the screen; boxes wholly off screen are never shown, so they must not hide names. */
const onScreen = (b: Box, cam: Camera): boolean => b.x1 > 0 && b.x0 < cam.w && b.y1 > 0 && b.y0 < cam.h;

/** Names shown so far this frame, with their world positions. */
export class NameLog {
  private readonly byName = new Map<string, Vec2[]>();
  add(name: string, at: Vec2): void {
    const l = this.byName.get(name);
    if (l) l.push(at); else this.byName.set(name, [at]);
  }
  /** A station name also counts as shown under its base name, without a trailing " Station" or " Central". */
  addStation(name: string, at: Vec2): void {
    this.add(name, at);
    const base = name.replace(/\s(Station|Central)$/, '');
    if (base !== name) this.add(base, at);
  }
  /** Whether `name` was added within m metres of `at`. */
  near(name: string, at: Vec2, m: number): boolean {
    const l = this.byName.get(name);
    if (!l) return false;
    for (const p of l) if (dist(p, at) <= m) return true;
    return false;
  }
}

export interface StopLabel { stopId: string; text: string; x: number; y: number; box: Box; colour: string; bus: boolean }

interface StopEntry { stop: TransitStop; bus: boolean }
const stopGrids = new WeakMap<TransitNetwork, SpatialGrid<StopEntry>>();

/** Non-rail stops in a grid, each with its kind (the mode of its first route). */
function stopGridFor(t: TransitNetwork, size: number): SpatialGrid<StopEntry> {
  let g = stopGrids.get(t);
  if (g) return g;
  g = new SpatialGrid<StopEntry>(size, 250);
  for (const stop of t.stops) {
    if (stop.railNode !== undefined) continue;
    g.insert({ stop, bus: stopMode(t, stop) === 'bus' }, { minX: stop.at.x, minY: stop.at.y, maxX: stop.at.x, maxY: stop.at.y });
  }
  stopGrids.set(t, g);
  return g;
}

/**
 * Stop names that fit, in placement order. which 'rapid' = underground and tram stops (z >= STOP_NAME_MIN_Z),
 * 'bus' = bus stops (z >= BUS_NAME_MIN_Z). Stops in view (plus 40 px) are tried busiest first, then by id; each
 * placed box is added to `placed`, each name to `log`. x, y: the text's left-middle anchor in screen px.
 * measure(text, bus) gives the width in px at that kind's font.
 */
export function placeStopLabels(city: City, cam: Camera, z: number, which: 'rapid' | 'bus',
  measure: (text: string, bus: boolean) => number, placed: Placed, log: NameLog): StopLabel[] {
  const bus = which === 'bus';
  const t = city.transit;
  if (!t || z < (bus ? BUS_NAME_MIN_Z : STOP_NAME_MIN_Z)) return [];
  const tl = cam.toWorld(-40, -40), br = cam.toWorld(cam.w + 40, cam.h + 40);
  const cands = stopGridFor(t, city.size).query({ minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y })
    .filter((e) => e.bus === bus && e.stop.at.x >= tl.x && e.stop.at.x <= br.x && e.stop.at.y >= tl.y && e.stop.at.y <= br.y);
  cands.sort((a, b) => b.stop.routeIds.length - a.stop.routeIds.length || (a.stop.id < b.stop.id ? -1 : a.stop.id > b.stop.id ? 1 : 0));
  const colour = bus ? t.routes.find((r) => r.mode === 'bus')?.colour ?? COLORS.stationText : COLORS.stationText;
  const dx = bus ? BUS_STOP_R + BUS_STOP_RING + 3 : STATION_R_PX + 4;
  const out: StopLabel[] = [];
  for (const { stop } of cands) {
    const s = cam.toScreen(stop.at.x, stop.at.y);
    const x = s.x + dx, y = s.y;
    const box = { x0: x - 2, y0: y - 8, x1: x + measure(stop.name, bus) + 2, y1: y + 8 };
    if (!onScreen(box, cam) || !placed.free(box) || log.near(stop.name, stop.at, STOP_REPEAT_M)) continue;
    placed.add(box);
    log.add(stop.name, stop.at);
    out.push({ stopId: stop.id, text: stop.name, x, y, box, colour, bus });
  }
  return out;
}

const stopFont = (bus: boolean): string => (bus ? `10px ${FONT}` : `600 11px ${FONT}`);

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

/** Draws district, station, stop and street names and house numbers in screen space over the tiles; returns the stop names drawn (rapid then bus). */
export function drawLabels(ctx: CanvasRenderingContext2D, city: City, cam: Camera): string[] {
  const z = cam.zoomLevel();
  const showDistricts = z <= DISTRICT_MAX_Z;
  const showMain = z >= MAIN_MIN_Z;
  const showLocal = z >= LOCAL_MIN_Z;
  const showNumbers = z >= NUMBER_MIN_Z;
  if (!showDistricts && !showMain && !showNumbers) return [];
  const data = dataFor(city);
  const tl = cam.toWorld(-40, -40), br = cam.toWorld(cam.w + 40, cam.h + 40);
  const view = { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
  const placed = new Placed();
  const log = new NameLog();
  const stopNames: string[] = [];
  const drawStops = (which: 'rapid' | 'bus'): void => {
    ctx.textAlign = 'left';
    for (const l of placeStopLabels(city, cam, z, which, (t, bus) => { ctx.font = stopFont(bus); return textWidth(ctx, t); }, placed, log)) {
      ctx.font = stopFont(l.bus);
      ctx.save();
      ctx.translate(l.x, l.y);
      halo(ctx, l.text, l.colour);
      ctx.restore();
      stopNames.push(l.text);
    }
    ctx.textAlign = 'center';
  };
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  // Water names first: a river is named wherever it runs, districts fit around it.
  if (z >= Math.min(RIVER_MIN_Z, TRIBUTARY_MIN_Z)) {
    ctx.font = `italic ${WATER_FONT_PX}px ${FONT}`;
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
    const stations = data.stations.filter((n) => z >= (n.station!.underground ? UNDERGROUND_MIN_Z : STATION_MIN_Z)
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
      if (!onScreen(box, cam) || !placed.free(box)) continue;
      placed.add(box);
      log.addStation(n.station!.name, n);
      ctx.save();
      ctx.translate(s.x + STATION_R_PX + 4, s.y);
      halo(ctx, n.station!.name, COLORS.stationText);
      ctx.restore();
    }
    ctx.textAlign = 'center';
  }
  drawStops('rapid');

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

  drawStops('bus');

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
  return stopNames;
}
