import { bbox, dist, pointAtChainage, pointInPolygon } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { datan2, dcos, dsin } from '../core/dmath';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot } from '../model/types';
import { STATION, waysAt } from './bridgeways';
import { deckAt } from './deck';
import { ground } from './ground';
import { passagesOf, type Inside } from './passages';
import type { PlaceLabel, Step, Viewpoint } from './types';

export const EYE_HEIGHT = 1.7;
export const STEP_LENGTH = 10;
export const SNAP_DIST = 150;
/** Coming out of a station that a footpath runs through, you stand this far beyond where the path is clear of its wall (m). */
const OUTSIDE = 2;
const LABEL_RADIUS = 30;
const FACING_SNAP = 60;
/** An entrance is viewed from a road within DOOR_SNAP of a point DOOR_AHEAD in front of its door; else from open ground. */
const DOOR_AHEAD = 8, DOOR_SNAP = 30;
/** Open-ground standing points, metres in front of the door, best first. */
const OPEN_BACK = [12, 9, 6, 3];
const CELL = 100;
const TWO_PI = 2 * Math.PI;

/** `from` and `to`: what there is of it; a path to a station ends before the rails (bridgeways.ts). */
interface EdgeInfo { e: GEdge; cum: number[]; len: number; from: number; to: number }
interface Seg { info: EdgeInfo; i: number }
interface Ctx {
  grid: SpatialGrid<Seg>;
  edges: Map<number, EdgeInfo>;
  /** node id -> ids of edges with an end there, ascending (a loop appears once). */
  atNode: Map<number, number[]>;
  /** edge id -> the paths that meet it part of the way along, and where. */
  joints: Map<number, { s: number; path: EdgeInfo; gap: number }[]>;
  streetName: Map<string, string>;
  plotGrid: SpatialGrid<Plot> | null;
  /** The stations whose ways over their footbridges are laid: those the viewer has come near to. */
  stations: Set<number>;
}
const cache = new WeakMap<City, Ctx>();

function lay({ grid, edges, atNode }: Pick<Ctx, 'grid' | 'edges' | 'atNode'>, e: GEdge): EdgeInfo {
  const cum = [0];
  for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + dist(e.pts[i - 1], e.pts[i]));
  const len = cum[cum.length - 1], info: EdgeInfo = { e, cum, len, from: 0, to: len };
  edges.set(e.id, info);
  for (let i = 1; i < e.pts.length; i++) {
    const a = e.pts[i - 1], b = e.pts[i];
    grid.insert({ info, i }, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
  }
  for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) {
    const l = atNode.get(n);
    if (l) l.push(e.id); else atNode.set(n, [e.id]);
  }
  return info;
}
function meet({ edges, joints }: Pick<Ctx, 'edges' | 'joints'>, path: EdgeInfo): void {
  const { meets } = path.e, on = meets && edges.get(meets.edge);
  if (!on) return;
  const j = { s: meets.s, path, gap: dist(path.e.pts[0], pointAtChainage(on.e.pts, meets.s).pt) }, l = joints.get(meets.edge);
  if (l) l.push(j); else joints.set(meets.edge, [j]);
}
/** Lays the ways of the stations within `r` of a point; what is near there is then the same however one came. */
function stationsBy(ctx: Ctx, city: City, p: Vec2, r: number): void {
  for (const n of city.rail.nodes) {
    if (!n.station || n.station.underground || n.hall || ctx.stations.has(n.id) || dist(n, p) > r + STATION) continue;
    ctx.stations.add(n.id);
    const { ways, left } = waysAt(city, n);
    for (const path of ways.map((e) => lay(ctx, e))) meet(ctx, path);
    for (const [id, [from, to]] of left) { const info = ctx.edges.get(id)!; info.from = from; info.to = to; }
  }
}

function ctxOf(city: City): Ctx {
  let c = cache.get(city);
  if (c) return c;
  const grid = new SpatialGrid<Seg>(city.size, CELL);
  const edges = new Map<number, EdgeInfo>();
  const atNode = new Map<number, number[]>();
  const joints: Ctx['joints'] = new Map();
  const edgeList = [...city.roads.edges].sort((p, q) => p.id - q.id);
  for (const e of edgeList) lay({ grid, edges, atNode }, e);
  for (const path of edges.values()) meet({ edges, joints }, path);
  const streetName = new Map<string, string>();
  for (const s of city.streets) streetName.set(s.id, s.name);
  c = { grid, edges, atNode, joints, streetName, plotGrid: null, stations: new Set() };
  cache.set(city, c);
  return c;
}

function deckZ(city: City, e: GEdge, pos: Vec2, s: number): number {
  if (e.within) {
    const { level } = e.within;
    let i = 1, from = 0;
    while (i + 1 < e.pts.length && from + dist(e.pts[i - 1], e.pts[i]) < s) { from += dist(e.pts[i - 1], e.pts[i]); i++; }
    return level[i - 1] + (level[i] - level[i - 1]) * Math.max(0, Math.min(1, (s - from) / (dist(e.pts[i - 1], e.pts[i]) || 1))) + EYE_HEIGHT;
  }
  if (e.bridge) return deckAt(city, e.pts, s) + EYE_HEIGHT;
  return ground(city, pos) + EYE_HEIGHT;
}

/** The stretch inside or against a station that s falls in, or null. */
const insideAt = (city: City, info: EdgeInfo, s: number): Inside | null => passagesOf(city).inside.get(info.e.id)?.find((p) => s > p.from - 0.5 && s < p.to + 0.5) ?? null;

/** Viewpoint as `make` gives it; from inside a station, moved out to the nearer side of it. */
function makeOutside(city: City, info: EdgeInfo, s: number, dir: 1 | -1): Viewpoint {
  const p = insideAt(city, info, s);
  if (p) {
    const ends = [p.from - OUTSIDE, p.to + OUTSIDE].filter((x) => x >= 0 && x <= info.len).sort((a, b) => Math.abs(a - s) - Math.abs(b - s));
    if (ends.length) s = ends[0];
  }
  return make(city, info, s, dir);
}

/** Viewpoint on `info` at chainage s, facing along (dir 1) or against (dir -1) the edge. */
function make(city: City, info: EdgeInfo, s: number, dir: 1 | -1): Viewpoint {
  const ss = Math.max(info.from, Math.min(info.to, s));
  const { pt, dir: d } = pointAtChainage(info.e.pts, ss);
  return { pos: pt, z: deckZ(city, info.e, pt, ss), edgeId: info.e.id, s: ss, heading: datan2(d.y * dir, d.x * dir) };
}

interface Hit { info: EdgeInfo; s: number; d2: number }
function nearest(ctx: Ctx, p: Vec2, maxDist: number, accept?: (e: GEdge) => boolean, at?: (q: Vec2) => boolean): Hit | null {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  let best: Hit | null = null;
  for (const { info, i } of ctx.grid.query({ minX: p.x - maxDist, minY: p.y - maxDist, maxX: p.x + maxDist, maxY: p.y + maxDist })) {
    if (accept && !accept(info.e)) continue;
    const a = info.e.pts[i - 1], b = info.e.pts[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const c0 = info.cum[i - 1], c1 = info.cum[i];
    if (c1 < info.from || c0 > info.to) continue;
    if (c1 > c0) t = Math.max((info.from - c0) / (c1 - c0), Math.min((info.to - c0) / (c1 - c0), t));
    const ex = p.x - (a.x + dx * t), ey = p.y - (a.y + dy * t);
    const d2 = ex * ex + ey * ey;
    if (at && !at({ x: a.x + dx * t, y: a.y + dy * t })) continue;
    // strict <: the first segment in insertion order (edge id, then index) wins ties
    if (d2 < (best ? best.d2 : maxDist * maxDist + 1e-9)) best = { info, s: info.cum[i - 1] + Math.sqrt(l2) * t, d2 };
  }
  return best;
}

/** Eye on the nearest road point within maxDist (default 150 m) of p, facing along the edge (a to b); null if none. */
export function viewpointAt(city: City, p: Vec2, maxDist: number = SNAP_DIST): Viewpoint | null {
  const ctx = ctxOf(city);
  // only a station whose ways may come nearer than the nearest road matters
  const road = nearest(ctx, p, maxDist);
  stationsBy(ctx, city, p, road ? Math.sqrt(road.d2) : maxDist);
  const h = nearest(ctx, p, maxDist);
  return h ? makeOutside(city, h.info, h.s, 1) : null;
}

function frontMid(pl: Plot): Vec2 {
  const a = pl.footprint[0], b = pl.footprint[1];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Eye on the street in front of the plot (nearest point to the middle of its front edge), facing the building; null if no road is near. */
export function viewpointFacing(city: City, plot: Plot): Viewpoint | null {
  const ctx = ctxOf(city);
  if (plot.entrance) return viewpointAtDoor(city, ctx, plot);
  const m = frontMid(plot);
  const h = nearest(ctx, m, FACING_SNAP, (e) => e.streetId === plot.streetId) ?? nearest(ctx, m, FACING_SNAP);
  if (!h) return null;
  const vp = makeOutside(city, h.info, h.s, 1);
  let cx = 0, cy = 0;
  for (const q of plot.footprint) { cx += q.x; cy += q.y; }
  cx /= plot.footprint.length; cy /= plot.footprint.length;
  vp.heading = datan2(cy - vp.pos.y, cx - vp.pos.x);
  return vp;
}

/**
 * Eye in front of a station entrance's door, looking at it (at the whole of its own building). Buildings on open ground
 * may stand far from any street: then the eye is on the ground before the door.
 */
function viewpointAtDoor(city: City, ctx: Ctx, plot: Plot): Viewpoint | null {
  const door = plot.entrance!.door;
  const [a, , , e] = plot.footprint;
  const l = dist(e, a) || 1;
  const nx = (a.x - e.x) / l, ny = (a.y - e.y) / l;
  const ahead = (m: number): Vec2 => ({ x: door.x + nx * m, y: door.y + ny * m });
  const inFront = (q: Vec2): boolean => (q.x - door.x) * nx + (q.y - door.y) * ny > 1.5;
  const target = ahead(DOOR_AHEAD);
  const h = nearest(ctx, target, DOOR_SNAP, (r) => r.streetId === plot.streetId, inFront) ?? nearest(ctx, target, DOOR_SNAP, undefined, inFront);
  let aim = door;
  if (plot.type === 'underground_entrance') {
    aim = { x: 0, y: 0 };
    for (const q of plot.footprint) { aim.x += q.x / plot.footprint.length; aim.y += q.y / plot.footprint.length; }
  }
  let vp: Viewpoint;
  if (h) vp = makeOutside(city, h.info, h.s, 1);
  else {
    const taken = (q: Vec2): boolean => city.plots.some((o) => o !== plot && o.type !== 'gap_site' && o.type !== 'car_park' && pointInPolygon(q, o.footprint));
    const pos = ahead(OPEN_BACK.find((m) => !taken(ahead(m))) ?? OPEN_BACK[OPEN_BACK.length - 1]);
    const back = nearest(ctx, pos, city.size);
    if (!back) return null;
    vp = { pos, z: ground(city, pos) + EYE_HEIGHT, edgeId: back.info.e.id, s: back.s, heading: 0, open: true };
  }
  vp.heading = datan2(aim.y - vp.pos.y, aim.x - vp.pos.x);
  return vp;
}

/**
 * Destinations reached by walking `d` metres from chainage s of `info` in direction dir; branches at a junction onto every
 * other edge. Nobody stops inside a station: they come out on its far side, or not at all if the path ends in there.
 */
function walk(city: City, ctx: Ctx, info: EdgeInfo, s: number, dir: 1 | -1, d: number, left = 4): Viewpoint[] {
  /** Where a stop at chainage x leads: there, or on out of the station it is in. */
  const stop = (f: EdgeInfo, x: number, way: 1 | -1): Viewpoint[] => {
    const p = insideAt(city, f, x);
    if (!p) return [make(city, f, x, way)];
    return left > 0 ? walk(city, ctx, f, x, way, (way > 0 ? p.to - x : x - p.from) + OUTSIDE, left - 1) : [];
  };
  const target = s + dir * d;
  const out: Viewpoint[] = [];
  // onto the paths that leave it on the way
  for (const j of ctx.joints.get(info.e.id) ?? []) {
    const far = (j.s - s) * dir;
    if (far > 0 && far < d || far === 0 && dir > 0) out.push(...stop(j.path, Math.max(0, Math.min(d - far - j.gap, j.path.len)), 1));
  }
  if (target >= info.from && target <= info.to) return [...stop(info, target, dir), ...out];
  // the path ends before the rails
  if (dir > 0 ? info.to < info.len : info.from > 0) return out;
  const node = dir > 0 ? info.e.b : info.e.a;
  const rem = d - (dir > 0 ? info.len - s : s);
  if (dir < 0 && info.e.meets) {
    // out on the street, either way
    const f = ctx.edges.get(info.e.meets.edge)!, { s: at } = info.e.meets, { gap } = ctx.joints.get(f.e.id)!.find((j) => j.path === info)!;
    for (const way of [1, -1] as const) out.push(...stop(f, Math.max(0, Math.min(f.len, at + way * Math.max(0, rem - gap))), way));
    return out;
  }
  for (const id of ctx.atNode.get(node) ?? []) {
    if (id === info.e.id) continue;
    const f = ctx.edges.get(id)!;
    if (f.e.a === node ? f.from > 0 : f.to < f.len) continue;
    if (f.e.a === node) out.push(...stop(f, Math.min(rem, f.len), 1));
    else out.push(...stop(f, Math.max(f.len - rem, 0), -1));
  }
  return out;
}

const turn = (h: number): number => (h < 0 ? h + TWO_PI : h);

/** The steps (about 10 m) available from a viewpoint, ordered by heading then edge then chainage. Never leaves the road graph. */
export function stepsFrom(city: City, vp: Viewpoint): Step[] {
  const ctx = ctxOf(city);
  stationsBy(ctx, city, vp.pos, STEP_LENGTH);
  const info = ctx.edges.get(vp.edgeId);
  if (!info) return [];
  if (vp.open) {
    // off the road: the one step is back to it
    const to = make(city, info, vp.s, 1);
    const sid = info.e.streetId;
    return [{ to, heading: datan2(to.pos.y - vp.pos.y, to.pos.x - vp.pos.x), streetName: sid !== undefined ? ctx.streetName.get(sid) ?? null : null }];
  }
  const steps: Step[] = [];
  for (const dir of [1, -1] as const) {
    const along = vp.s + dir * STEP_LENGTH;
    const sameEdge = along >= 0 && along <= info.len;
    for (const to of walk(city, ctx, info, vp.s, dir, STEP_LENGTH)) {
      let heading: number;
      if (sameEdge && to.edgeId === vp.edgeId) {
        const t = pointAtChainage(info.e.pts, vp.s).dir;
        heading = datan2(t.y * dir, t.x * dir);
      } else if (dist(vp.pos, to.pos) > 1e-6) heading = datan2(to.pos.y - vp.pos.y, to.pos.x - vp.pos.x);
      else heading = to.heading;
      const sid = ctx.edges.get(to.edgeId)!.e.streetId;
      steps.push({ to, heading, streetName: sid !== undefined ? ctx.streetName.get(sid) ?? null : null });
    }
  }
  steps.sort((p, q) => turn(p.heading) - turn(q.heading) || p.to.edgeId - q.to.edgeId || p.to.s - q.to.s);
  return steps;
}

/** Smallest absolute difference between two headings. */
export const angleBetween = (a: number, b: number): number => {
  let d = (a - b) % TWO_PI;
  if (d < 0) d += TWO_PI;
  return d > Math.PI ? TWO_PI - d : d;
};

/**
 * The step ArrowUp or ArrowDown takes for a viewer facing `heading`: the one nearest the way asked. From open ground the
 * one step may be a long way, so it is taken only if it lies that side of the viewer.
 */
export function keyStep(vp: Viewpoint, steps: Step[], heading: number, key: 'ArrowUp' | 'ArrowDown'): Step | null {
  const want = key === 'ArrowUp' ? heading : heading + Math.PI;
  let best: Step | null = null, bd = Infinity;
  for (const s of steps) {
    const d = angleBetween(s.heading, want);
    if (d < bd) { bd = d; best = s; }
  }
  return vp.open && bd > Math.PI / 2 ? null : best;
}

const COS_45 = 0.7071067811865476;

/** Direction of increasing house numbers (along the street line, outward from the centre) at the point of the street nearest `p`. */
function numberingDir(line: Vec2[], p: Vec2): Vec2 | null {
  let best: Vec2 | null = null, bd = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d2 = (p.x - a.x - dx * t) ** 2 + (p.y - a.y - dy * t) ** 2;
    if (d2 < bd) { bd = d2; const l = Math.sqrt(l2); best = { x: dx / l, y: dy / l }; }
  }
  return best;
}

/**
 * The plots of the viewpoint's street within 30 m, split into the two sides of the street as the viewer sees them.
 * "Facing along the street" is the heading when it is within 45 degrees of the street's tangent either way; otherwise
 * (a viewpoint that faces a building across the street) it is the direction of increasing house numbers, so the
 * sides never depend on which building is being looked at.
 */
export function labelPlots(city: City, vp: Viewpoint): { street: string | null; left: Plot[]; right: Plot[] } {
  const ctx = ctxOf(city);
  const info = ctx.edges.get(vp.edgeId);
  const sid = info?.e.streetId;
  const none = { street: info?.e.within?.name ?? null, left: [] as Plot[], right: [] as Plot[] };
  if (!info || sid === undefined) return none;
  const street = ctx.streetName.get(sid) ?? null;
  if (!ctx.plotGrid) {
    const g = new SpatialGrid<Plot>(city.size, CELL);
    for (const pl of city.plots) g.insert(pl, bbox(pl.footprint));
    ctx.plotGrid = g;
  }
  const t = pointAtChainage(info.e.pts, vp.s).dir;
  const hx = dcos(vp.heading), hy = dsin(vp.heading);
  const along = hx * t.x + hy * t.y;
  let dx: number, dy: number;
  if (Math.abs(along) >= COS_45) { const k = along > 0 ? 1 : -1; dx = t.x * k; dy = t.y * k; }
  else {
    const st = city.streets.find((q) => q.id === sid);
    const nd = st ? numberingDir(st.line, vp.pos) : null;
    dx = nd ? nd.x : t.x; dy = nd ? nd.y : t.y;
  }
  // left of travel in y-south coordinates is (dy, -dx) of the direction of travel, as in geom.projectToPolyline
  const r = LABEL_RADIUS;
  const left: Plot[] = [], right: Plot[] = [];
  for (const pl of ctx.plotGrid.query({ minX: vp.pos.x - r, minY: vp.pos.y - r, maxX: vp.pos.x + r, maxY: vp.pos.y + r })) {
    if (pl.streetId !== sid || pl.address.number === undefined) continue;
    const m = frontMid(pl);
    if (dist(m, vp.pos) > r) continue;
    (((m.x - vp.pos.x) * dy - (m.y - vp.pos.y) * dx >= 0 ? left : right)).push(pl);
  }
  return { street, left, right };
}

const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
/** Where p is: metres east and north of the map's bottom left corner, and the way a heading faces (y runs down the map). */
export function whereabouts(size: number, p: Vec2, heading: number): string {
  const eighth = ((Math.round(heading / (Math.PI / 4)) % 8) + 8) % 8;
  return `E ${Math.round(p.x)} · N ${Math.round(size - p.y)} · facing ${COMPASS[eighth]}`;
}

/** The street name and the house numbers on each side (plots of that street within 30 m). */
export function placeLabel(city: City, vp: Viewpoint): PlaceLabel {
  const { street, left, right } = labelPlots(city, vp);
  const edge = ctxOf(city).edges.get(vp.edgeId)?.e;
  const path = edge !== undefined && edge.cls === 'footpath' && edge.streetId === undefined;
  const range = (list: Plot[]): string | null => {
    let lo = Infinity, hi = -Infinity;
    for (const pl of list) {
      const a = pl.address.number!, b = pl.address.numberTo ?? a;
      lo = Math.min(lo, a, b);
      hi = Math.max(hi, a, b);
    }
    return lo === Infinity ? null : lo === hi ? `${lo}` : `${lo}–${hi}`;
  };
  return { street, left: range(left), right: range(right), path };
}
