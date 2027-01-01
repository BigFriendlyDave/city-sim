import { bbox, dist, pointAtChainage, polylineLength } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot, RailEdge, RailNode, Rise } from '../model/types';
import { deckAt } from './deck';
import { GROUND_STEP, corner, gradesIn, inCell, levelled, uncut } from './ground';
import { inShape, nearLine, nearShape } from './near';

// Where a road bridge crosses the railway the city has both on the ground. Where there is room the railway dips under
// the bridge in a cutting; where there is not it stays hidden inside the bridge. Where the bridge is at a station the whole
// station lies down in the cutting, with all its lines. Worked out from the city, stored nowhere.

/** From the railway to the road over it (m): a train, its wires, and the bridge's own depth. */
const HEADROOM = 5.2;
/** The slope down to the track and back takes this long at the most, and there is no cutting for less than the least (m). */
const RAMP_MOST = 110, RAMP_LEAST = 45;
/** The cutting's floor, from the middle of the line to where its banks start, and how far under the track it is (m). */
const FLOOR = 4.6, UNDER = 0.15;
/** Metres out for each metre up a bank: the gentlest that there is room for. */
const BANKS = [1.3, 0.8, 0.35];
/** The railway is back on the ground this far from a station's middle, a level crossing and water (m). */
const STATION = 45, HALL = 100, CROSSING = 8, WATER = 15;
/** What a bank keeps from buildings, from roads and from another railway (m). */
const WALL = 1, KERB = 0.5, TRACK = 3;
/** A station's wall stands in front of its cut, so a street, which is drawn on the uncut ground, can come right up to the railing: this far over the edge of the cut (m). */
const OVER_CUT = 1.25;
/** No cutting where the hillside above it rises further than this over the track (m). */
const RISE = 2.5;
const STEP = 5, CELL = 100;
/** A station's cutting has walls in place of banks. */
const UPRIGHT = 0.08;
/** A station goes down if a road bridge is this close to its middle, and then is level this far along each line, or a little less where the line is short; its floor is wide enough for platforms, and as narrow as any again a while after that (m). */
const SUNK_NEAR = 72, SUNK_LEVEL = 74, SUNK_SHORT = 60, SUNK_FLOOR = 8.2, SUNK_LEAST = 6, NARROWS = 15, STAYS = 3;
/** The bridges over a station are made this much longer at each end, the least that will do (m). */
const LONGER = [0, 3, 6];
/** Where a street is too close to the middle of a station its floor is narrow that far, the least that will do, and widens over so many metres to where its platforms can be. */
const TIGHT = [0, 8, 14, 20, 26], WIDENS = 5;
/** The walls stand this far in front of where the ground is cut away, which is as ragged as the grid it is drawn by (m). */
const WALL_BEFORE = 1.3;
/** A footpath that comes this near to a sunk station's middle is its own way in (m). */
const WAY_IN = 12;
/** A cell of the ground is cut into this many squares each way. */
export const FINE = 8;

/** One dip of a railway edge, with its floor narrow for `tight` metres from a station's middle: level between `from` and `to` metres along it, `deep` below the ground, back up over `up`/`down`. */
export interface Dip { from: number; to: number; deep: number; up: number; down: number; bank: number; station?: number; tight?: number }
interface Over { s: number; road: GEdge; at: number; half: number }
interface Piece { a: Vec2; b: Vec2; za: number; zb: number; wa: number; wb: number; bank: number }
interface Cuttings { sunk: Map<number, number>; all: Map<number, Sunk>; dips: Map<number, Dip[]>; pieces: Map<number, Piece[]>; fine: Map<number, Float32Array | null> }
const cache = new WeakMap<City, Cuttings>();

/** The width of a pavement (m). */
export const KERBS: Record<GEdge['cls'], number> = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 };
const key = (i: number, j: number): number => i * 1e6 + j;
const ease = (t: number): number => (t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t));
/** A dip that ends at a station, on the line's very end, has no slope there: a hair beyond it is as deep. */
const depthOf = (d: Dip, s: number): number => d.deep * (s < d.from && d.up > 0 ? ease((d.from - s) / d.up) : s > d.to && d.down > 0 ? ease((s - d.to) / d.down) : 1);
/** From the middle of the line to where the banks start: further beside platforms. */
const floorOf = (d: Dip, s: number): number => {
  if (d.station === undefined) return FLOOR;
  // the station is at the end that the line does not come up at
  const wide = Math.max(0, 1 - Math.max(0, d.from - s - STAYS, s - d.to - STAYS) / NARROWS), from = d.up > 0 ? d.to - s : s - d.from;
  return SUNK_LEAST + (SUNK_FLOOR - SUNK_LEAST) * (d.tight ? Math.min(wide, Math.max(0, Math.min(1, (from - d.tight) / WIDENS))) : wide);
};
const grow = (b: BBox, r: number): BBox => ({ minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r });

/** Where segments a→b and p→q cross, as shares of each. */
function meet(a: Vec2, b: Vec2, p: Vec2, q: Vec2): [number, number] | null {
  const rx = b.x - a.x, ry = b.y - a.y, wx = q.x - p.x, wy = q.y - p.y, k = rx * wy - ry * wx;
  if (k === 0) return null;
  const t = ((p.x - a.x) * wy - (p.y - a.y) * wx) / k, u = ((p.x - a.x) * ry - (p.y - a.y) * rx) / k;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

/** The same cuttings for a city that differs from one in nothing that bears on them. */
export const shareCuttings = (from: City, to: City): void => { cache.set(to, cuttingsOf(from)); };

function cuttingsOf(city: City): Cuttings {
  let c = cache.get(city);
  if (c) return c;
  c = { sunk: new Map(), all: new Map(), dips: new Map(), pieces: new Map(), fine: new Map() };
  cache.set(city, c);
  const roads = new SpatialGrid<GEdge>(city.size, CELL), plots = new SpatialGrid<Plot>(city.size, CELL), rail = new SpatialGrid<RailEdge>(city.size, CELL);
  for (const e of city.roads.edges) if (e.to === undefined) roads.insert(e, bbox(e.pts));
  for (const p of city.plots) if (p.type !== 'gap_site' && p.type !== 'car_park') plots.insert(p, bbox(p.footprint));
  for (const e of city.rail.edges) if (!e.tunnel) rail.insert(e, bbox(e.pts));
  const node = new Map(city.rail.nodes.map((n) => [n.id, n]));
  const waysIn = new Set<number>();
  for (const n of city.rail.nodes) if (n.station && !n.station.underground && !n.hall) for (const r of roads.query(grow(bbox([n]), WAY_IN))) if (r.cls === 'footpath' && nearLine(r.pts, n, WAY_IN)) waysIn.add(r.id);
  /** What is over each edge, and where it has to be on the ground. */
  const seen = new Map<number, Seen>();
  for (const e of [...city.rail.edges].sort((a, b) => a.id - b.id)) {
    if (e.tunnel || e.bridge) continue;
    const over: Over[] = [], foot: Seen['foot'] = [];
    let len = 0;
    /** Where the railway has to be on the ground: no dip reaches further than these. */
    const level: number[] = [];
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i], l = dist(a, b);
      for (const r of [...roads.query(grow(bbox([a, b]), 1))].sort((p, q) => p.id - q.id)) {
        let along = 0;
        for (let j = 1; j < r.pts.length; j++) {
          const p = r.pts[j - 1], q = r.pts[j], m = dist(p, q), hit = meet(a, b, p, q);
          if (hit) {
            const s = len + hit[0] * l, sin = Math.abs((b.x - a.x) * (q.y - p.y) - (b.y - a.y) * (q.x - p.x)) / (l * m);
            if (r.bridge) over.push({ s, road: r, at: along + hit[1] * m, half: (r.width / 2 + KERBS[r.cls] + 1) / Math.max(sin, 0.3) });
            else if (!waysIn.has(r.id)) { level.push(s); if (r.cls === 'footpath') foot.push({ s, edge: r.id }); }
          }
          along += m;
        }
      }
      len += l;
    }
    for (let s = 0; s <= len; s += STEP) {
      const p = pointAtChainage(e.pts, s).pt;
      if (city.water.some((w) => inShape(w.polygon, p))) level.push(s - WATER + CROSSING, s + WATER - CROSSING);
    }
    seen.set(e.id, { over, level, len, foot });
  }
  // once the city is laid out it is known which go down, and the paths to their stairs do not change that
  const sunk = city.rail.sunk ? new Map(city.rail.nodes.flatMap((n) => (n.down ? [[n.id, n.down] as const] : []))) : sink(city, node, seen, roads, plots, rail, waysIn);
  c.all = sunk;
  for (const [id, { deep }] of sunk) c.sunk.set(id, deep);
  for (const e of [...city.rail.edges].sort((a, b) => a.id - b.id)) {
    const at = seen.get(e.id);
    if (!at) continue;
    const { over, level, len } = at, dips: Dip[] = [...sunk.values()].flatMap((s) => s.dips.filter((d) => d.edge === e.id).map((d) => d.dip));
    if (!over.length && !dips.length) continue;
    // where its lines all end their edges start at the far end of the platforms
    const ends = [e.a, e.b].map((id) => { const n = node.get(id); return n?.hall ? HALL : n?.station ? STATION : 0; });
    const low = dips.slice();
    for (const o of over) {
      if (riseAt(city, e, o.s) > 0) continue;
      if (low.some((d) => o.s - o.half >= d.from && o.s + o.half <= d.to)) continue;
      const from = o.s - o.half, to = o.s + o.half;
      let lo = ends[0], hi = len - ends[1];
      // on a line from a raised station only where that is on the ground
      for (let s = 0; s <= len; s += STEP) if (riseAt(city, e, s) > 0) { if (s <= o.s) lo = Math.max(lo, s); else hi = Math.min(hi, s); }
      for (const s of level) if (s <= o.s) lo = Math.max(lo, s + CROSSING); else hi = Math.min(hi, s - CROSSING);
      const up = Math.min(RAMP_MOST, from - lo), down = Math.min(RAMP_MOST, hi - to);
      if (up < RAMP_LEAST || down < RAMP_LEAST) continue;
      const deep = deepUnder(city, e, o, len);
      if (deep <= 0.1) continue;
      for (const bank of BANKS) {
        const dip: Dip = { from, to, deep, up, down, bank };
        if (!clear(city, e, dip, roads, plots, rail)) continue;
        dips.push(dip);
        break;
      }
    }
    if (!dips.length) continue;
    c.dips.set(e.id, dips);
    pieces(city, c, e, dips);
  }
  return c;
}

/** The bridges over a station, each made longer by so much at each end where it runs on as one other street. */
function lengthen(over: GEdge[], by: number, at: ReadonlyMap<number, GEdge[]>): Span[] {
  return [...new Set(over)].flatMap((b) => {
    const on: Span['on'] = [];
    let pts = b.pts;
    for (const end of [b.a, b.b]) {
      const next = (at.get(end) ?? []).filter((r) => r !== b && r.cls !== 'footpath' && !r.within), [r] = next;
      if (next.length !== 1 || r.bridge || r.a === r.b || polylineLength(r.pts) < by + 4) continue;
      const start = r.a === end, more = trimmed(start ? r.pts : [...r.pts].reverse(), 0, by);
      on.push({ edge: r.id, start: start ? by : 0, end: start ? 0 : by });
      pts = end === b.b ? [...pts, ...more.slice(1)] : [...more.slice(1).reverse(), ...pts];
    }
    return on.length ? [{ edge: b.id, pts, on }] : [];
  });
}
/** The part of a line from so far along to so far. */
export function trimmed(pts: Vec2[], from: number, to: number): Vec2[] {
  let gone = 0;
  const mid = pts.filter((p, i) => { if (i) gone += dist(pts[i - 1], p); return gone > from + 0.01 && gone < to - 0.01; });
  return [pointAtChainage(pts, from).pt, ...mid, pointAtChainage(pts, to).pt];
}
const solids = new WeakMap<readonly Span[], Map<number, Vec2[]>>();
/** The line of a street without what lies on a bridge made longer. */
export function solidOf(r: GEdge, spans: readonly Span[] | undefined): Vec2[] {
  if (!spans?.length) return r.pts;
  let m = solids.get(spans);
  if (!m) { m = new Map(); solids.set(spans, m); }
  let out = m.get(r.id);
  if (!out) {
    const on = spans.flatMap((x) => x.on.filter((o) => o.edge === r.id)), start = Math.max(0, ...on.map((o) => o.start)), end = Math.max(0, ...on.map((o) => o.end)), total = on.length ? polylineLength(r.pts) : 0;
    out = on.length && start + end < total - 1 ? trimmed(r.pts, start, total - end) : r.pts;
    m.set(r.id, out);
  }
  return out;
}

/** What crosses a railway edge, and how far along: `level`: where it has to be on the ground; `foot`: those of them that are footpaths. */
interface Seen { over: Over[]; level: number[]; len: number; foot: { s: number; edge: number }[] }

/** How far the railway has to go down to pass under a bridge. */
function deepUnder(city: City, e: RailEdge, o: Over, len: number): number {
  let high = -Infinity, under = Infinity;
  for (let k = 0; k <= 8; k++) high = Math.max(high, bedAt(city, e, Math.max(0, Math.min(len, o.s - o.half + (2 * o.half * k) / 8))));
  for (let k = -2; k <= 2; k++) under = Math.min(under, deckAt(city, o.road.pts, o.at + k * 2));
  return high - under + HEADROOM;
}

/** A bridge that is drawn longer than it is, over the wider cutting of a station: its line, and how much of the streets it runs on as lies on it, at their starts and ends (m). */
export interface Span { edge: number; pts: Vec2[]; on: { edge: number; start: number; end: number }[] }
/** `paths`: the footpaths that go over its lines, which need bridges; `spans`: the bridges that are made longer. */
export interface Sunk { deep: number; dips: { edge: number; dip: Dip }[]; paths?: number[]; spans?: Span[] }
/** The stations that go down under the road over them, where there is room along every line: how far, and their dips. */
function sink(city: City, node: Map<number, RailNode>, seen: Map<number, Seen>, roads: SpatialGrid<GEdge>, plots: SpatialGrid<Plot>, rail: SpatialGrid<RailEdge>, waysIn: ReadonlySet<number>): Map<number, Sunk> {
  const out = new Map<number, Sunk>(), at = new Map<number, GEdge[]>();
  for (const r of city.roads.edges) for (const k of [r.a, r.b]) { const l = at.get(k); if (l) l.push(r); else at.set(k, [r]); }
  for (const n of [...node.values()].sort((a, b) => a.id - b.id)) {
    if (!n.station || n.station.underground || n.hall) continue;
    const own = city.rail.edges.filter((e) => e.a === n.id || e.b === n.id).sort((a, b) => a.id - b.id);
    if (!own.length || own.some((e) => !seen.has(e.id) || e.a === e.b)) continue;
    // along each line from the station
    const arms = own.map((e) => {
      const { over, level, len, foot } = seen.get(e.id)!, back = e.a !== n.id, far = node.get(back ? e.a : e.b);
      const from = (s: number): number => (back ? len - s : s);
      const most = len - (far?.hall ? HALL : far?.station ? STATION : 0), until = (l: number[]): number => Math.min(most, ...l.map((s) => from(s) - CROSSING));
      // footpaths can go over it on bridges, but for one where it comes up
      const end = until(level), past = until(level.filter((s) => !foot.some((f) => f.s === s && from(s) < SUNK_LEVEL)));
      return { e, back, len, over: over.map((o) => ({ o, s: from(o.s) })), end: past, paths: end < past ? foot.filter((f) => from(f.s) < SUNK_LEVEL) : [] };
    });
    const above = arms.flatMap((a) => a.over.filter((x) => x.s < SUNK_NEAR).map((x) => deepUnder(city, a.e, x.o, a.len)));
    if (!above.length) continue;
    const deep = Math.max(...above);
    if (deep < 1) continue; // the road is high enough already
    const bridges = arms.flatMap((a) => a.over.filter((x) => x.s - x.o.half < SUNK_LEVEL + RAMP_MOST).map((x) => x.o.road)), ways = new Set([...waysIn, ...arms.flatMap((a) => a.paths.map((p) => p.edge))]);
    for (const [by, tight] of LONGER.flatMap((b) => TIGHT.map((t) => [b, t] as const))) {
      const spans = by ? lengthen(bridges, by, at) : undefined;
      const dips: Sunk['dips'] = [];
      for (const a of arms) {
        // a bridge just past the platforms is passed under before the line comes up again, if there is room
        const more = a.over.filter((x) => x.s + x.o.half > SUNK_LEVEL && x.s < SUNK_LEVEL + RAMP_MOST && deepUnder(city, a.e, x.o, a.len) <= deep + 0.3).map((x) => x.s + x.o.half);
        let dip: Dip | null = null;
        for (const to of [...more.sort((p, q) => q - p), SUNK_LEVEL, SUNK_SHORT]) {
          const up = Math.min(RAMP_MOST, a.end - to);
          if (up < RAMP_LEAST) continue;
          for (const ramp of [up, (up + RAMP_LEAST) / 2, RAMP_LEAST]) {
            const d: Dip = a.back ? { from: a.len - to, to: a.len, deep, up: ramp, down: 0, bank: UPRIGHT, station: n.id, ...(tight ? { tight } : {}) } : { from: 0, to, deep, up: 0, down: ramp, bank: UPRIGHT, station: n.id, ...(tight ? { tight } : {}) };
            if (!dip && clear(city, a.e, d, roads, plots, rail, own, ways, spans)) dip = d;
          }
          if (dip) break;
        }
        if (!dip) break;
        dips.push({ edge: a.e.id, dip });
      }
      if (dips.length !== arms.length) continue;
      const paths = arms.flatMap((a) => a.paths.map((p) => ({ ...p, e: a.e })));
      // a bridge for a path is no higher than the ground beside it
      if (paths.some((p) => bedAt(city, p.e, p.s) - deep + HEADROOM > uncut(city, pointAtChainage(p.e.pts, p.s).pt) + 0.5)) break;
      out.set(n.id, { deep, dips, ...(spans?.length ? { spans } : {}), ...(paths.length ? { paths: [...new Set(paths.map((p) => p.edge))] } : {}) });
      break;
    }
  }
  return out;
}

/** Whether a dip's banks stay clear of everything beside the railway; `own`: the lines that go down with it, `ways`: paths that lead down to it. */
function clear(city: City, e: RailEdge, d: Dip, roads: SpatialGrid<GEdge>, plots: SpatialGrid<Plot>, rail: SpatialGrid<RailEdge>, own: readonly RailEdge[] = [e], ways?: ReadonlySet<number>, spans?: readonly Span[]): boolean {
  for (let s = d.from - d.up; s <= d.to + d.down; s += STEP) {
    const FLOOR = floorOf(d, s);
    const deep = depthOf(d, s), { pt: p, dir } = pointAtChainage(e.pts, s);
    // the ground by the water is drawn lower, which a cutting's own finer ground does not know, however shallow it is
    for (const w of city.water) {
      if (nearShape(w.polygon, p, FLOOR + deep * d.bank + GROUND_STEP * 1.5)) return false;
    }
    if (deep < 0.05) continue;
    const bed = bedAt(city, e, s);
    // on a hillside the upper bank goes further up
    let rise = 0;
    for (const k of [1, -1]) for (const m of [1, 1.5]) {
      const off = k * m * (FLOOR + deep * d.bank);
      rise = Math.max(rise, uncut(city, { x: p.x - dir.y * off, y: p.y + dir.x * off }) - bed);
    }
    if (rise > RISE) return false;
    const wide = FLOOR + (deep + rise) * d.bank, near = grow(bbox([p]), wide + 20);
    for (const q of plots.query(near)) if (nearShape(q.footprint, p, wide + WALL)) return false;
    for (const r of roads.query(near)) if (!r.bridge && !ways?.has(r.id) && nearLine(solidOf(r, spans), p, r.width / 2 + KERBS[r.cls] + wide + (d.bank === UPRIGHT ? -OVER_CUT : KERB))) return false;
    for (const o of rail.query(near)) if (!own.includes(o) && nearLine(o.pts, p, wide + TRACK)) return false;
  }
  return true;
}

/** The railway has two tracks, trains keeping left: from the middle of the line to the middle of each (m). */
export const RAIL_TRACK = 1.7;
/** Half the flat top of the railway's bed (m): it is level across, on the higher side's ground. */
export const RAIL_BED = 3.3;
/** The height the railway's bed is on, before any dip, `s` metres along. */
export function bedAt(city: City, e: RailEdge, s: number): number {
  const { pt, dir } = pointAtChainage(e.pts, s);
  let z = uncut(city, pt);
  for (const k of [RAIL_BED, -RAIL_BED]) z = Math.max(z, uncut(city, { x: pt.x - dir.y * k, y: pt.y + dir.x * k }));
  return z;
}

function pieces(city: City, c: Cuttings, e: RailEdge, dips: Dip[]): void {
  for (const d of dips) {
    let a: { p: Vec2; z: number; w: number } | null = null;
    const n = Math.ceil((d.to + d.down - d.from + d.up) / STEP);
    for (let k = 0; k <= n; k++) {
      const s = d.from - d.up + ((d.to + d.down - d.from + d.up) * k) / n, p = pointAtChainage(e.pts, s).pt;
      const deep = depthOf(d, s), b = { p, z: bedAt(city, e, s) - deep - Math.min(UNDER, deep), w: floorOf(d, s) }; // it ends without a step
      if (a) {
        const piece: Piece = { a: a.p, b: p, za: a.z, zb: b.z, wa: a.w, wb: b.w, bank: d.bank };
        const box = grow(bbox([a.p, p]), Math.max(a.w, b.w) + (d.deep + 2 * RISE) * d.bank);
        for (let i = Math.floor(box.minX / GROUND_STEP); i <= Math.floor(box.maxX / GROUND_STEP); i++) {
          for (let j = Math.floor(box.minY / GROUND_STEP); j <= Math.floor(box.maxY / GROUND_STEP); j++) {
            const l = c.pieces.get(key(i, j));
            if (l) l.push(piece); else c.pieces.set(key(i, j), [piece]);
          }
        }
      }
      a = b;
    }
  }
}

/** `z`, or lower where a cutting is at p. */
function carved(list: Piece[], p: Vec2, z: number): number {
  for (const { a, b, za, zb, wa, wb, bank } of list) {
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const h = za + (zb - za) * t + Math.max(0, dist(p, { x: a.x + dx * t, y: a.y + dy * t }) - wa - (wb - wa) * t) / bank;
    if (h < z) z = h;
  }
  return z;
}

/** The drawn ground at p, cuttings and all: the same from any viewpoint. */
export function surfaceAt(city: City, p: Vec2): number {
  const z = uncut(city, p), list = cuttingsOf(city).pieces.get(key(Math.floor(p.x / GROUND_STEP), Math.floor(p.y / GROUND_STEP)));
  return list ? carved(list, p, z) : z;
}
/** Whether there is room for a platform `s` metres along an edge in a station's dip. */
export const wideAt = (city: City, e: RailEdge, s: number): boolean => (cuttingsOf(city).dips.get(e.id) ?? []).every((d) => d.station === undefined || floorOf(d, s) > SUNK_FLOOR - 0.01);
/** How far the ground at p has been cut down (m). */
export const cutAt = (city: City, p: Vec2): number => uncut(city, p) - surfaceAt(city, p);

/** The heights of a cell of the world's ground grid that a cutting goes through or that is levelled, (FINE + 1) each way in rows; else null. */
export function fineCell(city: City, i: number, j: number): Float32Array | null {
  const c = cuttingsOf(city), k = key(i, j), list = c.pieces.get(k), grades = gradesIn(city, i, j);
  if (!list && !grades) return null;
  let out = c.fine.get(k);
  if (out !== undefined) return out;
  const z = new Float32Array((FINE + 1) * (FINE + 1));
  const z00 = corner(city, i, j), z10 = corner(city, i + 1, j), z01 = corner(city, i, j + 1), z11 = corner(city, i + 1, j + 1);
  let cut = false;
  for (let v = 0; v <= FINE; v++) for (let u = 0; u <= FINE; u++) {
    const flat = inCell(u / FINE, v / FINE, z00, z10, z01, z11);
    const p = { x: (i + u / FINE) * GROUND_STEP, y: (j + v / FINE) * GROUND_STEP }, even = grades ? levelled(grades, p, flat) : flat;
    const h = list ? carved(list, p, even) : even;
    if (h !== flat) cut = true;
    z[v * (FINE + 1) + u] = h;
  }
  out = cut ? z : null;
  c.fine.set(k, out);
  return out;
}

const risen = new WeakMap<City, Map<number, Rise & { z: number }>>();
/** How far a railway edge is over the ground `s` metres along it, on its way down from a raised station (m). */
export function riseAt(city: City, e: RailEdge, s: number): number {
  let m = risen.get(city);
  if (!m) { m = new Map(city.rail.nodes.flatMap((n) => (n.hall?.up?.rises ?? []).map((r) => [r.edge, { ...r, z: n.hall!.up!.z }] as const))); risen.set(city, m); }
  const r = m.get(e.id), d = r ? r.at + r.dir * s : 0;
  if (!r || d >= r.flat + r.long) return 0;
  return (r.z - bedAt(city, e, s)) * (d <= r.flat ? 1 : ease((d - r.flat) / r.long));
}
/** How far a railway edge has dipped below the ground `s` metres along it: less than 0 where it is raised (m). */
export function dipAt(city: City, e: RailEdge, s: number): number {
  let deep = 0;
  for (const d of cuttingsOf(city).dips.get(e.id) ?? []) deep = Math.max(deep, depthOf(d, s));
  return deep > 0 ? deep : 0 - riseAt(city, e, s);
}
/** How far down in a cutting of its own a station lies (m): 0 if it is on the ground. */
export const sunkBy = (city: City, node: number): number => cuttingsOf(city).sunk.get(node) ?? 0;
/** The stations that are down in a cutting, and their dips. */
export const sunkIn = (city: City): ReadonlyMap<number, Sunk> => cuttingsOf(city).all;
/** From the middle of the line to the wall beside it, in a station's dip. */
export const wallOf = (d: Dip, s: number): number => floorOf(d, s) - WALL_BEFORE;
export const depthIn = depthOf;
/** The crossings that have a cutting, for checks: by railway edge. */
export const dipsOf = (city: City): ReadonlyMap<number, readonly Dip[]> => cuttingsOf(city).dips;
