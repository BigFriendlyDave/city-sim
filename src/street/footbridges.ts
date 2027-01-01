// Footbridges between the two platforms of an ordinary station: a roofed walkway over the wires, with a stair down beside each
// platform, behind it. They belong to their station, never to the viewpoint, and stand clear of whatever is there already.
import { bbox, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, GEdge, Plot, RailEdge, RailNode, WaterBody } from '../model/types';
import { bedAt, sunkBy } from './cuttings';
import type { World } from './greenery';
import { uncut } from './ground';
import { inBox, nearLine, nearShape, shapesBy } from './near';
import { PLATFORM, SLOPE, platformsOf } from './platforms';
import type { SceneFlight, SceneFootbridge, ScenePlatform } from './types';

/** Half the walkway's width, how wide the stairs are, and the walkway's floor over the line: clear of the wires (m). */
const HALF = 1.1, WIDE = 2.1, OVER = 6.8;
/** The stairs: the most one step rises, how deep it is, and the landing half way (m). */
const RISE = 0.172, TREAD = 0.28, LANDING = 1.5;
/** How much room there is at their foot to turn on to the platform, and the longest that a path from there to it may be (m). */
const TURN = 1.8, PATH = 34;
/** Where a stair goes down to the ground instead: the floor at its foot, and the furthest from there to the slope at the platform's end; that is less good than one to the platform (m). */
const APRON = 1.2, WALK = 24, GROUND = 1.5;
/** What it keeps from buildings, from the kerb, from paths, from water and from other railways (m). */
const WALL = 0.5, KERB = 0.5, WAY = 0.3, WATER = 0.8, RAIL = 4.5;
/** It is not where the platform's name or its board is in the way of the foot of the stairs (m). */
const BOARD = 1.3;
/** Two edges at a station that turn less than this between them (the cosine) are one line. */
const IN_LINE = 0.9;
/** Places along the line that are tried, this far past the platforms, and no nearer to the station's middle than this: clear of its canopy (m). */
const STEP = 2, FAR = 46, CANOPY = 6;

const AROUND = [[-70, -70], [70, 70]] as const;

const caches = new WeakMap<City, Map<number, SceneFootbridge | null>>();

/** A point of the bridge: x along the line and y to the left of that, from its middle. */
export const bridgePoint = (b: Pick<SceneFootbridge, 'at' | 'along'>, x: number, y: number): Vec2 =>
  ({ x: b.at.x + b.along.x * x - b.along.y * y, y: b.at.y + b.along.y * x + b.along.x * y });

/** How far the stairs are over their foot `x` metres out from the walkway's side. */
export function flightAt(t: SceneFlight, x: number): number {
  const top = (t.steps - t.rest) * t.tread, up = x <= top ? t.steps - x / t.tread : x <= top + t.landing ? t.rest : t.rest - (x - top - t.landing) / t.tread;
  return Math.max(0, Math.min(t.steps, up)) * t.rise;
}

/** A platform beside the line through its station: on which side, and from where to where along it. */
interface Beside { f: ScenePlatform; side: 1 | -1; from: number; to: number }
interface Line { pts: Vec2[]; edges: { e: RailEdge; at(s: number): number; from: number; to: number }[]; node: number }

/** The line that two platforms are both beside, through the station; null if they are on lines that meet at an angle. */
function lineOf(w: World, n: RailNode, [f, g]: ScenePlatform[]): Line | null {
  const edges = w.city.rail.edges.filter((e) => (e.a === n.id || e.b === n.id) && !e.tunnel).sort((a, b) => a.id - b.id);
  const on = (p: ScenePlatform): RailEdge | undefined => edges.find((e) => projectToPolyline(e.pts, p.pts[p.pts.length >> 1]).dist < 0.05);
  const first = on(f), second = on(g), away = (e: RailEdge): Vec2[] => (e.a === n.id ? e.pts : [...e.pts].reverse());
  if (!first || !second) return null;
  const lead = (e: RailEdge): Vec2 => pointAtChainage(away(e), 1).dir;
  const other = first !== second ? second : edges.find((e) => { const a = lead(e), b = lead(first); return e !== first && a.x * b.x + a.y * b.y < -IN_LINE; });
  if (other) { const a = lead(first), b = lead(other); if (a.x * b.x + a.y * b.y > -IN_LINE) return null; }
  const back = polylineLength(first.pts), pts = [...away(first)].reverse();
  const out: Line = { pts, node: back, edges: [{ e: first, from: 0, to: back, at: (s) => (first.a === n.id ? back - s : s) }] };
  if (other) {
    const long = polylineLength(other.pts);
    out.pts = [...pts, ...away(other).slice(1)];
    out.edges.push({ e: other, from: back, to: back + long, at: (s) => (other.a === n.id ? s - back : back + long - s) });
  }
  return out;
}

function beside(line: Vec2[], f: ScenePlatform): Beside {
  const a = projectToPolyline(line, f.pts[0]).s, b = projectToPolyline(line, f.pts[f.pts.length - 1]).s;
  return { f, side: (b > a ? f.side : -f.side) as 1 | -1, from: Math.min(a, b), to: Math.max(a, b) };
}

/** The height of a platform at a place along its own line. */
function topAt(f: ScenePlatform, p: Vec2): number {
  const { s } = projectToPolyline(f.pts, p);
  let i = 1, gone = 0;
  while (i + 1 < f.pts.length && gone + dist(f.pts[i - 1], f.pts[i]) < s) { gone += dist(f.pts[i - 1], f.pts[i]); i++; }
  const t = Math.max(0, Math.min(1, (s - gone) / (dist(f.pts[i - 1], f.pts[i]) || 1)));
  return f.z[i - 1] + (f.z[i] - f.z[i - 1]) * t + PLATFORM.top;
}

/** What is about a station, and might be in the way of its bridge: looked up once, since so many places are tried. */
interface Near { city: City; plots: Plot[]; roads: { e: GEdge; r: number }[]; rail: RailEdge[]; water: WaterBody[] }
function nearOf(w: World, pts: Vec2[], own: Set<number>): Near {
  const b = bbox(pts), m = 20, box = { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
  return {
    city: w.city, plots: w.plots.query(box).filter((q) => q.type !== 'gap_site'), rail: w.rail.query(box).filter((r) => !r.tunnel && !own.has(r.id)), water: shapesBy(w.city.water, box),
    roads: w.roads.query(box).filter((r) => !r.within).map((e) => ({ e, r: e.cls === 'footpath' ? e.width / 2 + WAY : w.reach(e) + KERB })),
  };
}

/** Those of them within REACH of a place: no stair from there goes further. */
const REACH = 70;
function closeTo(n: Near, p: Vec2): Near {
  const by = (pts: Vec2[]): boolean => inBox(pts, p, REACH);
  return { city: n.city, plots: n.plots.filter((q) => by(q.footprint)), roads: n.roads.filter((r) => by(r.e.pts)), rail: n.rail.filter((r) => by(r.pts)), water: n.water.filter((b) => by(b.polygon)) };
}

/** Whether nothing stands at p or runs over it. */
function free(w: Near, p: Vec2, paths = true): boolean {
  for (const q of w.plots) if (nearShape(q.footprint, p, WALL)) return false;
  for (const { e, r } of w.roads) if ((paths || e.cls !== 'footpath') && nearLine(e.pts, p, r)) return false;
  for (const r of w.rail) if (nearLine(r.pts, p, RAIL)) return false;
  return w.water.every((b) => !nearShape(b.polygon, p, WATER));
}

/** The stair beside one platform of a bridge at `c` along the line, going down one way or the other; null if it does not fit. */
function flight(w: Near, line: Line, c: number, b: Pick<SceneFootbridge, 'at' | 'along' | 'deck'>, q: Beside, dir: 1 | -1): SceneFlight | null {
  const { side, f } = q, guess = Math.ceil((OVER - PLATFORM.top) / RISE) * TREAD + LANDING, [near, end] = dir > 0 ? [q.from, q.to] : [q.to, q.from];
  // its foot is beside the platform, or a path goes on from there to it
  const start = (c - near) * dir + HALF + guess, along = Math.max(0, 0.6 - start), stop = HALF + guess + along + TURN;
  if (along > PATH || (end - c) * dir < stop + 0.6) return null;
  const join = pointAtChainage(line.pts, c + dir * (stop - TURN / 2)).pt, foot = topAt(f, join), steps = Math.ceil((b.deck - foot) / RISE), rise = (b.deck - foot) / steps, run = steps * TREAD + LANDING, till = stop - HALF;
  // behind the platform all the way, though the line bends
  let y0: number = PLATFORM.far;
  const inner: Vec2[] = [];
  const local = (p: Vec2): Vec2 => { const x = p.x - b.at.x, y = p.y - b.at.y; return { x: (x * b.along.x + y * b.along.y) * dir, y: (y * b.along.x - x * b.along.y) * side }; };
  for (let d = -HALF; d <= stop + 0.01; d += 0.5) {
    const s = c + dir * d, { pt, dir: u } = pointAtChainage(line.pts, s), back = { x: pt.x - u.y * PLATFORM.far * side, y: pt.y + u.x * PLATFORM.far * side }, at = local(back);
    y0 = Math.max(y0, at.y);
    if (d >= stop - TURN - 0.01) inner.push(at);
  }
  if (inner.some((p) => y0 - p.y > 0.7)) return null;
  y0 += 0.06;
  const y1 = y0 + WIDE;
  let low = Infinity;
  for (let x = -HALF; x <= stop + 0.5; x += 1) for (const y of [y0, (y0 + y1) / 2, y1]) {
    const p = bridgePoint(b, x * dir, y * side), land = uncut(w.city, p);
    if (land > foot - 0.1 || land < foot - 5 || !free(w, p)) return null;
    low = Math.min(low, land);
  }
  const n = f.pts.length - 1;
  for (const i of [f.board?.at ?? f.pts.length >> 1, Math.max(1, Math.round(n * 0.25))]) { const x = local(f.pts[i]).x; if (x > stop - TURN - BOARD && x < stop + BOARD) return null; }
  return { side, dir, y0, y1, foot, steps, rest: steps >> 1, rise, tread: TREAD, landing: LANDING, run, till, turn: TURN, inner: inner.map((p) => ({ x: p.x - HALF, y: p.y })), low: low - 0.5 };
}

/** A stair that goes down to the ground, from where people walk on to the slope at the near end of the platform; null if it does not fit. */
function toGround(w: Near, line: Line, c: number, b: Pick<SceneFootbridge, 'at' | 'along' | 'deck'>, q: Beside, dir: 1 | -1): SceneFlight | null {
  const near = dir > 0 ? q.from : q.to, left = (near - c) * dir - SLOPE - HALF, y0 = PLATFORM.far + 0.06, y1 = y0 + WIDE, at = (x: number, y: number): Vec2 => bridgePoint(b, (HALF + x) * dir, y * q.side);
  let run = Math.ceil(OVER / RISE) * TREAD + LANDING, foot = 0, steps = 0;
  if (left < run + APRON || left > run + APRON + WALK) return null;
  // on the highest ground at its foot
  for (let k = 0; k < 2; k++) {
    foot = Math.max(...[run, run + APRON].flatMap((x) => [y0, y1].map((y) => uncut(w.city, at(x, y))))) + 0.05;
    steps = Math.ceil((b.deck - foot) / RISE);
    run = steps * TREAD + LANDING;
  }
  const t: SceneFlight = { side: q.side, dir, y0, y1, foot, steps, rest: steps >> 1, rise: (b.deck - foot) / steps, tread: TREAD, landing: LANDING, run, till: run + APRON, turn: 0, inner: [], low: 0, ground: true };
  if (steps < 30 || left < t.till) return null;
  let low = Infinity;
  for (let x = -2 * HALF; x <= t.till + 0.5; x += 1) for (const y of [y0, (y0 + y1) / 2, y1]) {
    const p = at(x, y), land = uncut(w.city, p);
    if (land > t.foot + Math.max(0, flightAt(t, x) - 0.4) + 0.05 || land < t.foot - 3 || !free(w, p)) return null;
    low = Math.min(low, land);
  }
  // and over the grass from there
  for (let x = t.till; x <= left + 0.5; x += 1) for (const y of [5, (y0 + y1) / 2]) if (!free(w, at(x, y), false)) return null;
  return { ...t, low: low - 0.5 };
}

function build(w: World, n: RailNode): SceneFootbridge | null {
  if (!n.station || n.station.underground || n.hall || sunkBy(w.city, n.id) > 0) return null;
  const both = platformsOf(w, n.id);
  if (both.length !== 2) return null;
  const line = lineOf(w, n, both);
  if (!line) return null;
  const sides = both.map((f) => beside(line.pts, f)), own = new Set(line.edges.map((x) => x.e.id));
  if (sides[0].side === sides[1].side) return null;
  let best: SceneFootbridge | null = null, least = Infinity;
  const lo = Math.max(1, Math.min(...sides.map((q) => q.from)) - FAR), hi = Math.min(polylineLength(line.pts) - 1, Math.max(...sides.map((q) => q.to)) + FAR);
  const near = nearOf(w, [lo, (lo + hi) / 2, hi].flatMap((c) => AROUND.map(([x, y]) => { const { pt } = pointAtChainage(line.pts, Math.max(0, Math.min(polylineLength(line.pts), c))); return { x: pt.x + x, y: pt.y + y }; })), own);
  for (let k = Math.ceil((lo - line.node) / STEP); k * STEP + line.node <= hi; k++) {
    const c = line.node + k * STEP;
    if (c < lo || Math.abs(k * STEP) < CANOPY || Math.abs(k * STEP) / 20 >= least) continue;
    const { pt: at, dir: along } = pointAtChainage(line.pts, c), piece = line.edges.find((x) => c <= x.to) ?? line.edges[line.edges.length - 1];
    if (piece.e.bridge) continue;
    const b = { at, along, deck: bedAt(w.city, piece.e, piece.at(c)) + OVER };
    const found: SceneFlight[] = [], here = closeTo(near, at);
    let cost = Math.abs(k * STEP) / 20;
    for (const q of sides) {
      const two = ([1, -1] as const).flatMap((dir) => flight(here, line, c, b, q, dir) ?? []).sort((x, y) => x.till - y.till || y.dir - x.dir);
      const down = two[0] ?? toGround(here, line, c, b, q, 1) ?? toGround(here, line, c, b, q, -1);
      if (!down) break;
      found.push(down);
      cost += (down.till - down.run) / 4 + (down.ground ? GROUND : 0);
    }
    if (found.length < 2 || cost >= least) continue;
    least = cost;
    best = { node: n.id, ...b, half: HALF, flights: found };
  }
  return best;
}

/** The footbridge of the station at a railway node, if it has one. */
export function footbridgeOf(w: World, n: RailNode): SceneFootbridge | null {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let b = c.get(n.id);
  if (b === undefined) { b = build(w, n); c.set(n.id, b); }
  return b;
}

/** Whether p is where a stair of the bridge stands, or within r of that. */
export const inStair = (b: SceneFootbridge, p: Vec2, r: number): boolean => b.flights.some((t) => {
  const dx = p.x - b.at.x, dy = p.y - b.at.y, x = (dx * b.along.x + dy * b.along.y) * t.dir, y = (dy * b.along.x - dx * b.along.y) * t.side;
  return y > t.y0 - r && y < t.y1 + r && x > -b.half - r && x < b.half + t.till + r;
});

/** Whether p is under a footbridge or its stairs, where they stand, or within r of that. */
export function underBridge(b: SceneFootbridge, p: Vec2, r: number): boolean {
  const dx = p.x - b.at.x, dy = p.y - b.at.y, x = dx * b.along.x + dy * b.along.y, y = dy * b.along.x - dx * b.along.y;
  return b.flights.some((t) => {
    const a = x * t.dir, o = y * t.side;
    if (o < -r || o > t.y1 + r || a < -b.half - r || a > b.half + t.till + r) return false;
    // the walkway; the stair; and where people turn on to the platform from its foot
    return a < b.half + r || o > t.y0 - r || (o > PLATFORM.far - 1 && a > b.half + t.till - t.turn - r);
  });
}
