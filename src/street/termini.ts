// A station where lines from different sides all end is generated as a single point with the lines meeting at an angle. Here
// it is laid out as a real one: a pair of tracks for each line, side by side, that split up once clear of the platforms.
// Only what is drawn is laid afresh: journeys, people and cases go on using the railway as it was generated.
import { dcos, dsin } from '../core/dmath';
import { bbox, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { Journey } from '../transit/planner';
import type { City, GEdge, Grade, RailEdge, RailNode, Rise, TransitNetwork } from '../model/types';
import { addDepots } from './depots';
import { BANK_REACH, GROUND_STEP, levelled, uncut } from './ground';
import { addStairs } from './sunken';
import { riseAt, shareCuttings } from './cuttings';
import { inShape } from './near';
import { FRONT, PITCH, ROOF, TRACKS, WALL, entranceOf, frontAt, halfWide, hallGate, hallPlan, hallPoint, hallWays, stairReach } from './hall';
import { movePaths, rewalk } from './pathways';
import type { Moved } from './pathways';
import { PLATFORM } from './platformsize';

/** Half the length of the tracks beside the platforms (m). */
const HALL = TRACKS;
/** The sharpest a line may turn once out of the platforms (its radius, m). */
const TIGHT = 60;
/** What the hall and the lines from it keep from buildings and roads, and from other railways and the water (m). */
const HALL_CLEAR = 1.5, LINE_CLEAR = 4.5, RAIL_CLEAR = 9, WET = 3;
/** The hall's middle is looked for this far from the station's, in these steps; the lines are back on their own ways by MOST (m). */
const ACROSS = 80, GRID = 10, LEAST = 60, MOST = 460, HOP = 20;
/** The most that the ground may differ in height under the hall (m). */
const LEVEL = 1.2;
/** On a slope, up to this much, the ground is levelled at a middle height: this far beyond the walls; the tracks go down or up from there by this share more than they did, and a path by that in all (m). */
const STEEP = 6, PAD = 2, TRACK_GRADE = 0.04, PATH_GRADE = 0.12;
/** Half the width of the level strip under a track and under a path, and how far a track's narrows away where it is back on the ground (m). */
const STRIP = 4.6, PATH_STRIP = 2.3, TAPER = 20;
/** Lines that turn less than this between them (the cosine) go straight on through each other. */
const IN_LINE = 0.9;
/** How many places to look at closely, of those that look best at a glance. */
const CLOSELY = 12;
/** A station without a path of its own has one laid from a street no further than this from its front, more or less straight out of it (the cosine). */
const STREET = 120, AHEAD = 0.5;
/** The lines keep this far from that path (m). */
const PATH_CLEAR = 7;
const TURNS = 18, SAMPLES = 24, CELL = 2;

type Rail = City['rail'];
/** What a path along the railway has instead of the first `upTo` metres of `way`, which starts at the station's old place. */
export interface Swap { way: Vec2[]; upTo: number; pts: Vec2[] }
/** `moved`: the paths to stations that were laid again. */
export interface Relaid { rail: Rail; roads: City['roads']; swaps: Swap[]; moved: Moved[] }

/** A line from the station to where it next meets something: its edges in order, turned to lead away. */
interface Arm { edges: RailEdge[]; pts: Vec2[]; starts: number[]; most: number; dir: Vec2 }
/** How a line comes down from a raised station: level for `flat` metres from the platforms' end, then down over `long`. */
interface Climb { flat: number; long: number }
interface Curve { climb?: Climb; arm: number; end: 1 | -1; lane: number; upTo: number; pts: Vec2[]; wet: [number, number] | null; cost: number }

/** A raised station is this far over the highest ground under it; a street under the railway needs so much from it to the rails, and a path (m). */
const HIGH = 7, OVER_STREET = 6.9, OVER_PATH = 3.6;
/** It comes down over one of these lengths, no steeper than this on the whole; then it is on the ground for so long before a street (m). */
const DOWN = [240, 200, 160, 130], DOWN_GRADE = 0.07, DOWN_CLEAR = [50, 12];
/** Its lines may be back on their own ways further out, and the path to its doors longer and at more of an angle (m; the cosine). Half the width of its doorway (m). It had better not come from nearer than the first to where two roads meet, which people may not get round: that counts as so much more. */
const OFF_END = 3, AT_CORNER = 4, MOST_UP = 640, STREET_UP = 170, AHEAD_UP = 0.05, DOORWAY = 8;
const BUILT = 1, ROAD = 2, WATER = 4, OTHER = 8, HALL_BUILT = 16, HOUSE = 32, STREETS = 64, SHORE = 128;
/** What is around a station, on a fine grid: what is within its clearance of each cell. */
class Ground {
  private readonly n: number;
  private readonly x0: number; private readonly y0: number;
  private readonly cells: Uint8Array;
  constructor(c: Vec2, most: number) { this.n = Math.ceil((2 * (most + 2 * ACROSS)) / CELL); this.cells = new Uint8Array(this.n * this.n); this.x0 = c.x - (this.n * CELL) / 2; this.y0 = c.y - (this.n * CELL) / 2; }
  /** Beyond the grid nothing may go. */
  at(p: Vec2): number {
    const i = Math.floor((p.x - this.x0) / CELL), j = Math.floor((p.y - this.y0) / CELL);
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? 255 : this.cells[j * this.n + i];
  }
  private each(b: BBox, r: number, f: (p: Vec2) => boolean, bit: number): void {
    const lo = (v: number, o: number): number => Math.max(0, Math.floor((v - r - o) / CELL)), hi = (v: number, o: number): number => Math.min(this.n - 1, Math.floor((v + r - o) / CELL));
    for (let j = lo(b.minY, this.y0); j <= hi(b.maxY, this.y0); j++) for (let i = lo(b.minX, this.x0); i <= hi(b.maxX, this.x0); i++) {
      if (!(this.cells[j * this.n + i] & bit) && f({ x: this.x0 + (i + 0.5) * CELL, y: this.y0 + (j + 0.5) * CELL })) this.cells[j * this.n + i] |= bit;
    }
  }
  line(pts: Vec2[], r: number, bit: number): void {
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
      this.each(bbox([a, b]), r, (p) => {
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)), ex = p.x - a.x - dx * t, ey = p.y - a.y - dy * t;
        return ex * ex + ey * ey < r * r;
      }, bit);
    }
  }
  /** A polygon and everything within r of it, filled a row at a time. */
  area(poly: Vec2[], r: number, bit: number): void {
    this.line([...poly, poly[0]], r, bit);
    const b = bbox(poly);
    for (let j = Math.max(0, Math.floor((b.minY - this.y0) / CELL)); j < this.n && this.y0 + j * CELL <= b.maxY; j++) {
      const y = this.y0 + (j + 0.5) * CELL, xs: number[] = [];
      poly.forEach((p, k) => { const q = poly[(k + 1) % poly.length]; if (p.y > y !== q.y > y) xs.push(p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x)); });
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const to = Math.min(this.n - 1, Math.floor((xs[k + 1] - this.x0) / CELL - 0.5));
        for (let i = Math.max(0, Math.ceil((xs[k] - this.x0) / CELL - 0.5)); i <= to; i++) this.cells[j * this.n + i] |= bit;
      }
    }
  }
}

const kerb = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 } as const;

/** For a raised station HALL_BUILT is where a path is under its lines, and streets and paths are in the way of nothing but its front. */
function groundOf(city: City, n: Vec2, arms: Arm[], door: boolean, raised = false): Ground {
  const most = raised ? MOST_UP : MOST, g = new Ground(n, most), r = most + 2 * ACROSS, box: BBox = { minX: n.x - r, minY: n.y - r, maxX: n.x + r, maxY: n.y + r };
  const near = (pts: Vec2[]): boolean => { const b = bbox(pts); return b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY; };
  for (const p of city.plots) if (p.type !== 'gap_site' && near(p.footprint)) { g.area(p.footprint, LINE_CLEAR, BUILT); g.area(p.footprint, HALL_CLEAR, raised ? HOUSE : HALL_BUILT | HOUSE); }
  for (const e of city.roads.edges) if (near(e.pts)) {
    // a path may cross the lines, but not the hall; the one that leads to the station ends in the middle of it
    if (e.cls === 'footpath') { if (!door || !e.pts.some((p) => dist(p, n) < 1)) g.line(e.pts, e.width / 2 + (raised ? LINE_CLEAR : HALL_CLEAR), HALL_BUILT); continue; }
    g.line(e.pts, e.width / 2 + kerb[e.cls] + LINE_CLEAR, ROAD); if (!raised) g.line(e.pts, e.width / 2 + kerb[e.cls] + HALL_CLEAR, HALL_BUILT);
    g.line(e.pts, e.width / 2 + kerb[e.cls] + 0.5, STREETS);
  }
  // the ground by the water is drawn lower, which finer ground does not know
  for (const w of city.water) if (near(w.polygon)) { g.area(w.polygon, WET, WATER); g.area(w.polygon, GROUND_STEP * 1.5, SHORE); }
  const own = new Set(arms.flatMap((a) => a.edges));
  for (const e of city.rail.edges) if (!e.tunnel && !own.has(e) && near(e.pts)) g.line(e.pts, RAIL_CLEAR, OTHER);
  return g;
}

function armsOf(city: City, n: RailNode, at: Map<number, RailEdge[]>, nodes: Map<number, RailNode>, reach = MOST): Arm[] {
  return (at.get(n.id) ?? []).filter((e) => !e.tunnel).map((first) => {
    const edges: RailEdge[] = [], pts: Vec2[] = [], starts: number[] = [];
    let e = first, from = n.id, len = 0;
    for (;;) {
      const own = e.a === from ? e.pts : [...e.pts].reverse(), to = e.a === from ? e.b : e.a;
      edges.push(e); starts.push(len);
      for (let i = pts.length ? 1 : 0; i < own.length; i++) pts.push(own[i]);
      len += polylineLength(own);
      const node = nodes.get(to)!, on = (at.get(to) ?? []).filter((o) => o !== e);
      if (node.station) { len -= 2 * HALL; break; } // it has platforms of its own
      if (len > reach || on.length !== 1 || on[0].tunnel) break;
      from = to; e = on[0];
    }
    return { edges, pts, starts, most: Math.min(reach, len - 10), dir: pointAtChainage(pts, 30).dir };
  });
}

/** The way from a pair of tracks to a place on its line, by a smooth curve; null if it turns too sharply or something is there. */
function curve(g: Ground, arm: Arm, from: Vec2, way: Vec2, upTo: number, pull: number, raised = false): { pts: Vec2[]; wet: Curve['wet']; tight: number } | null {
  const { pt, dir } = pointAtChainage(arm.pts, upTo), far = dist(from, pt);
  if (far < 30 || (pt.x - from.x) * way.x + (pt.y - from.y) * way.y < 0) return null;
  const l = far * pull, a = { x: from.x + way.x * l, y: from.y + way.y * l }, b = { x: pt.x - dir.x * l, y: pt.y - dir.y * l };
  const pts: Vec2[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES, u = 1 - t, p = u * u * u, q = 3 * t * u * u, r = 3 * t * t * u, s = t * t * t;
    pts.push({ x: p * from.x + q * a.x + r * b.x + s * pt.x, y: p * from.y + q * a.y + r * b.y + s * pt.y });
  }
  let tight = Infinity;
  for (let i = 1; i < SAMPLES; i++) {
    const ax = pts[i].x - pts[i - 1].x, ay = pts[i].y - pts[i - 1].y, bx = pts[i + 1].x - pts[i].x, by = pts[i + 1].y - pts[i].y;
    const la = Math.sqrt(ax * ax + ay * ay), lb = Math.sqrt(bx * bx + by * by), turn = Math.abs(ax * by - ay * bx) / (la * lb || 1);
    if (ax * bx + ay * by <= 0) return null;
    tight = Math.min(tight, (la + lb) / 2 / (turn + 1e-9));
    if (tight < TIGHT) return null;
  }
  let wet: Curve['wet'] = null;
  for (const [i, p] of pts.entries()) {
    const on = g.at(p);
    if (on & (raised ? BUILT | OTHER : BUILT | ROAD | OTHER)) return null;
    // a raised line goes over the water as it does over the streets
    if (raised || !(on & WATER)) continue;
    if (wet && wet[1] < i - 1) return null; // over it once at the most
    wet = [wet ? wet[0] : i, i];
  }
  // over water only where its line has a bridge too: by that bridge, or by one in its stead
  const k = edgeAt(arm, upTo);
  if (raised) return arm.edges[k].bridge ? null : { pts, wet, tight };
  if (arm.edges[k].bridge ? !k || !wet || wet[1] < SAMPLES : wet && (k < 2 || !arm.edges[k - 1].bridge || wet[1] >= SAMPLES)) return null;
  if (wet && wet[0] < 2) return null;
  return { pts, wet, tight };
}
const edgeAt = (arm: Arm, s: number): number => { let k = 0; while (k + 1 < arm.starts.length && arm.starts[k + 1] <= s) k++; return k; };

/** How a line can come down from a raised station at height z, over streets and paths until it is on the ground; null if it cannot. */
function climbOf(city: City, g: Ground, arm: Arm, pts: Vec2[], upTo: number, z: number): Climb | null {
  const fresh = polylineLength(pts), line = [...pts, ...cut(arm.pts, upTo)], wet = arm.edges.findIndex((e, i) => e.bridge && arm.starts[i] + polylineLength(e.pts) > upTo), far = (wet < 0 ? arm.most : Math.min(arm.most, arm.starts[wet] - 10)) - upTo + fresh, STEP = 4;
  const spots: { d: number; on: number; land: number }[] = [];
  for (let d = 0, i = 1, gone = 0, l = dist(line[0], line[1]); d <= far; d += STEP) {
    while (d > gone + l && i + 1 < line.length) { gone += l; i++; l = dist(line[i - 1], line[i]); }
    const a = line[i - 1], b = line[i], t = l ? Math.min(1, (d - gone) / l) : 0, p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    spots.push({ d, on: g.at(p), land: uncut(city, p) });
  }
  const flats = [ROOF - HALL + 2, ...spots.filter((s, i) => s.on & (ROAD | HALL_BUILT | WATER) && !((spots[i + 1]?.on ?? 0) & (ROAD | HALL_BUILT | WATER))).map((s) => s.d + 2 * STEP)];
  for (const clear of DOWN_CLEAR) for (const flat of flats) for (const long of DOWN) {
    const end = flat + long;
    if (end > far || z - spots[Math.round(end / STEP)]?.land > long * DOWN_GRADE) continue;
    if (spots.every(({ d, on, land }) => {
      if (d >= end) return !(on & ROAD || (on & WATER && d < fresh)) || d > (d < fresh ? Infinity : end + clear);
      const t = Math.max(0, d - flat) / long, up = (z - land) * (1 - t * t * (3 - 2 * t));
      return !(on & (BUILT | OTHER)) && (!(on & WATER) || up >= OVER_PATH) && (!(on & ROAD) || up >= OVER_STREET) && (!(on & HALL_BUILT) || up >= OVER_PATH);
    })) return { flat, long };
  }
  return null;
}

/** The best way out for an arm from one end of one pair of tracks; none if it would cost `cap` or more. */
function best(g: Ground, arm: Arm, i: number, from: Vec2, way: Vec2, end: 1 | -1, lane: number, hop: number, pulls: number[], up?: { city: City; z: number }, cap = Infinity): Curve | null {
  let out: Curve | null = null;
  for (let upTo = LEAST; upTo <= arm.most; upTo += hop) {
    if (upTo / 100 >= (out?.cost ?? cap)) break;
    for (const pull of pulls) {
      const c = curve(g, arm, from, way, upTo, pull, !!up);
      if (!c) continue;
      const cost = upTo / 100 + (5 * TIGHT) / c.tight + (c.wet ? dist(c.pts[c.wet[0]], c.pts[c.wet[1]]) / 20 : 0);
      if (cost >= (out?.cost ?? cap)) continue;
      const climb = up && climbOf(up.city, g, arm, c.pts, upTo, up.z);
      if (climb !== null) out = { arm: i, end, lane, upTo, pts: c.pts, wet: c.wet, cost, ...(climb ? { climb } : {}) };
    }
  }
  return out;
}

const orders = (n: number): number[][] => (n < 2 ? [[0]] : orders(n - 1).flatMap((o) => Array.from({ length: n }, (_, k) => [...o.slice(0, k), n - 1, ...o.slice(k)])));

/** Where a path from a street starts: that road, how far along it, its middle there and its kerb. */
interface Start { edge: GEdge; s: number; mid: Vec2; kerb: Vec2; corner?: number }
interface Site { at: Vec2; along: Vec2; side: 1 | -1; cost: number; from?: Start; up?: boolean; stairs?: 1 | -1 }
interface Plan extends Site { curves: Curve[]; grades?: Grade[]; z?: number }
const lanePoint = (s: Site, n: number, lane: number, x: number): Vec2 => {
  const off = (lane - (n - 1) / 2) * PITCH;
  return { x: s.at.x + s.along.x * x - s.along.y * off, y: s.at.y + s.along.y * x + s.along.x * off };
};

/** Whether the lines, once out of the platforms, keep clear of each other and of the hall. */
function apart(arms: Arm[], s: Site, curves: Curve[], ramp: number): boolean {
  const n = curves.length, wide = halfWide(n) + 3, front = frontAt(n, s.up) + ramp + 3;
  const ways = curves.map((c) => {
    const out = c.pts.slice(1), { pts } = arms[c.arm];
    let at = 0;
    for (let i = 1; i < pts.length && at < c.upTo + 200; i++) {
      const l = dist(pts[i - 1], pts[i]);
      for (let d = 0; d < l; d += 6) if (at + d > c.upTo) out.push({ x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * d) / l, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * d) / l });
      at += l;
    }
    return out;
  });
  const gate = { x: s.at.x - s.along.y * s.side * (front - 3), y: s.at.y + s.along.x * s.side * (front - 3) };
  if (s.from && ways.some((w) => w.some((p) => projectToPolyline([s.from!.kerb, gate], p).dist < PATH_CLEAR))) return false;
  return ways.every((w, i) => w.every((p) => {
    const dx = p.x - s.at.x, dy = p.y - s.at.y;
    const x = Math.abs(dx * s.along.x + dy * s.along.y), y = s.side * (dy * s.along.x - dx * s.along.y);
    if ((x < HALL && Math.abs(y) < wide) || (x < FRONT.half + 3 && y > 0 && y < front)) return false;
    return ways.every((o, j) => j <= i || o.every((q) => { const x = p.x - q.x, y = p.y - q.y; return x * x + y * y > RAIL_CLEAR * RAIL_CLEAR; }));
  }));
}

/** Streets that a path to a station may start from, near it. */
function streetsBy(city: City, n: Vec2): GEdge[] {
  const r = ACROSS * 1.5 + STREET + 60;
  return city.roads.edges.filter((e) => (e.cls === 'local' || e.cls === 'main' || e.cls === 'lane') && !e.bridge && projectToPolyline(e.pts, n).dist < r).sort((a, b) => a.id - b.id);
}

/** The shortest straight path from a street to a station's gate, whose front faces `out`; null if something is in the way of them all. */
function startOf(g: Ground, streets: GEdge[], gate: Vec2, out: Vec2, raised = false): Start | null {
  let best: Start | null = null, least = raised ? STREET_UP : STREET;
  for (const edge of streets) {
    const { s, dist: far } = projectToPolyline(edge.pts, gate), reach = edge.width / 2 + kerb[edge.cls];
    if (far >= least || far < reach + 1) continue;
    const { pt: mid, dir } = pointAtChainage(edge.pts, s), to = { x: (mid.x - gate.x) / far, y: (mid.y - gate.y) / far };
    // at the end of a road it would come from its corner
    if (to.x * out.x + to.y * out.y < (raised ? AHEAD_UP : AHEAD) || Math.abs(to.x * dir.x + to.y * dir.y) > 0.1) continue;
    let ok = true;
    for (let d = 0; d < far - reach && ok; d += 2) {
      const on = g.at({ x: gate.x + to.x * d, y: gate.y + to.y * d });
      if (on & (HOUSE | WATER | OTHER) || (on & ROAD && d < far - reach - LINE_CLEAR - 3)) ok = false;
    }
    if (!ok) continue;
    least = far;
    best = { ...(raised && (s < OFF_END || s > polylineLength(edge.pts) - OFF_END) ? { corner: AT_CORNER } : {}), edge, s, mid, kerb: { x: mid.x - to.x * (reach - 0.2), y: mid.y - to.y * (reach - 0.2) } };
  }
  return best;
}

/** How the ground is levelled for a station on a slope, its lines and its path; null if that would change what stands near it. */
function gradesOf(city: City, g: Ground, arms: Arm[], s: Plan, z: number, door: Vec2 | null): Grade[] | null {
  const m = arms.length, node = { ...s.at, hall: { along: s.along } as never }, at = (x: number, y: number): Vec2 => hallPoint(node, x, y), front = frontAt(m) + FRONT.ramp, wide = halfWide(m) + 2 * WALL + PAD;
  const out: Grade[] = [
    { a: at(-ROOF - PAD, 0), b: at(ROOF + PAD, 0), za: z, zb: z, wa: wide, wb: wide, square: true },
    { a: at(0, 0), b: at(0, s.side * (front + 1)), za: z, zb: z, wa: FRONT.half + PAD, wb: FRONT.half + PAD, square: true },
  ];
  for (const c of s.curves) {
    const arm = arms[c.arm], pts = [...c.pts, ...cut(arm.pts, c.upTo)], most = Math.min(polylineLength(c.pts) + arm.most - c.upTo, polylineLength(pts));
    // the tracks climb and fall as they did, and what the levelling adds to that fades away
    const apron = ROOF + PAD - HALL, more = z - uncut(city, pointAtChainage(pts, apron).pt), fade = Math.max(TAPER, (Math.abs(more) * 1.5) / TRACK_GRADE), end = apron + fade;
    if (end > most) return null;
    let last: { p: Vec2; z: number; w: number } | null = null;
    for (let k = -1, steps = Math.ceil(fade / 5); k <= steps; k++) {
      const d = k < 0 ? 0 : apron + (fade * k) / steps, p = pointAtChainage(pts, d).pt, t = Math.max(0, k) / steps, land = uncut(city, p);
      const h = k <= 0 ? z : land + more * (1 - t * t * (3 - 2 * t)), w = STRIP * Math.min(1, (end - d) / TAPER);
      if (last) out.push({ a: last.p, b: p, za: last.z, zb: h, wa: last.w, wb: w });
      last = { p, z: h, w };
    }
  }
  // the path, from just off the pavement: the street is left as it is
  const gate = at(0, s.side * front), start = s.from?.kerb ?? door!, long = dist(start, gate), off = s.from ? 1.5 : 0, on = (d: number): Vec2 => ({ x: start.x + ((gate.x - start.x) * d) / long, y: start.y + ((gate.y - start.y) * d) / long });
  const from = on(off), zero = uncut(city, from), slope = (z - zero) / (long - off);
  if (long < off + 5 || Math.abs(slope) > PATH_GRADE) return null;
  out.push({ a: from, b: on(off + 4), za: zero, zb: zero + slope * 4, wa: 0, wb: PATH_STRIP }, { a: on(off + 4), b: gate, za: zero + slope * 4, zb: z, wa: PATH_STRIP, wb: PATH_STRIP });
  // nothing that is there stands on ground that changes, and every bank ends in time
  const cells = new Map<number, Grade[]>();
  for (const e of out) {
    const r = Math.max(e.wa, e.wb) * (e.square ? 1.5 : 1) + BANK_REACH, lo = (v: number): number => Math.floor((v - r) / GROUND_STEP), hi = (v: number): number => Math.floor((v + r) / GROUND_STEP);
    for (let i = lo(Math.min(e.a.x, e.b.x)); i <= hi(Math.max(e.a.x, e.b.x)); i++) for (let j = lo(Math.min(e.a.y, e.b.y)); j <= hi(Math.max(e.a.y, e.b.y)); j++) {
      const l = cells.get(i * 1e6 + j);
      if (l) l.push(e); else cells.set(i * 1e6 + j, [e]);
    }
  }
  for (const [k, list] of cells) for (let u = 1; u < GROUND_STEP; u += 2) for (let v = 1; v < GROUND_STEP; v += 2) {
    const i = Math.floor(k / 1e6), p = { x: i * GROUND_STEP + u, y: (k - i * 1e6) * GROUND_STEP + v }, on = g.at(p);
    if (!(on & (HOUSE | STREETS | SHORE | OTHER))) continue;
    const land = uncut(city, p);
    if (Math.abs(levelled(list, p, land) - land) > 0.001) return null;
  }
  return out;
}

/** Where a station goes that is raised over the streets, or on level ground, or on a slope: by its own path, that ends at `door`; or, with none, by a path from a street. */
function planOf(city: City, n: RailNode, door: Vec2 | null, arms: Arm[], raised = false): (slope: boolean) => Plan | null {
  const streets = door ? [] : streetsBy(city, n);
  const g = groundOf(city, n, arms, !!door, raised), ramp = raised ? FRONT.yard : FRONT.ramp, m = arms.length, wide = halfWide(m), sites: Site[] = [];
  /** The highest and the lowest ground under a hall. */
  const landOf = (s: Site): [number, number] => {
    const land = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((o) => uncut(city, { x: s.at.x + s.along.x * x * HALL - s.along.y * o * wide, y: s.at.y + s.along.y * x * HALL + s.along.x * o * wide })));
    return [Math.max(...land), Math.min(...land)];
  };
  for (let h = 0; h < TURNS; h++) {
    const a = (h * Math.PI) / TURNS, along = { x: dcos(a), y: dsin(a) };
    for (let u = -ACROSS; u <= ACROSS; u += GRID) for (let v = -ACROSS; v <= ACROSS; v += GRID) for (const way of door ? [0] : [1, -1]) {
      const s: Site = { at: { x: n.x + u, y: n.y + v }, along, side: (door ? (door.y - n.y - v) * along.x - (door.x - n.x - u) * along.y : way) >= 0 ? 1 : -1, cost: 0, ...(raised ? { up: true } : {}) };
      const free = (x: number, o: number): boolean => !(g.at({ x: s.at.x + along.x * x - along.y * o, y: s.at.y + along.y * x + along.x * o }) & (raised ? HOUSE | SHORE | OTHER : HALL_BUILT | WATER | OTHER));
      let ok = true;
      for (let x = -ROOF; x <= ROOF && ok; x += 6) for (let o = -8; o <= 8; o++) if (!free(x, (o * (wide + 2 * WALL)) / 8)) { ok = false; break; }
      // the station front, the slope to its doors, and the path to that
      const far = frontAt(m, raised) + ramp, half = raised ? DOORWAY : FRONT.half;
      for (let x = -half; x <= half && ok; x += 4) for (let o = wide; o <= far; o += raised ? 2 : 4) if (!free(x, s.side * o) || (raised && g.at({ x: s.at.x + along.x * x - along.y * s.side * o, y: s.at.y + along.y * x + along.x * s.side * o }) & (STREETS | HALL_BUILT))) { ok = false; break; }
      if (!ok) continue;
      if (raised) {
        // room beside it for the stairs, one way or the other
        const long = stairReach(landOf(s)[0] + HIGH + PLATFORM.top - uncut(city, { x: s.at.x - along.y * s.side * (wide + 1), y: s.at.y + along.x * s.side * (wide + 1) })) + 1;
        for (const e of [1, -1] as const) {
          let room = true;
          for (let x = DOORWAY; x < long + 2 && room; x += 2) for (const o of [wide + 1, wide + 3, far - ramp]) { const at = Math.min(x, long); if (!free(e * at, s.side * o) || g.at({ x: s.at.x + along.x * e * at - along.y * s.side * o, y: s.at.y + along.y * e * at + along.x * s.side * o }) & (STREETS | HALL_BUILT)) { room = false; break; } }
          if (room) { s.stairs = e; break; }
        }
        if (!s.stairs) continue;
      }
      const gate = { x: s.at.x - along.y * s.side * far, y: s.at.y + along.x * s.side * far }, out = { x: -along.y * s.side, y: along.x * s.side };
      if (door) {
        const long = dist(gate, door);
        if ((door.x - gate.x) * out.x + (door.y - gate.y) * out.y < 0) continue;
        for (let d = 0; d < long && ok; d += 2) if (g.at({ x: gate.x + ((door.x - gate.x) * d) / long, y: gate.y + ((door.y - gate.y) * d) / long }) & (HALL_BUILT | WATER | OTHER)) ok = false;
      } else {
        const from = startOf(g, streets, gate, out, raised);
        if (from) s.from = from; else ok = false;
      }
      if (!ok) continue;
      s.cost = Math.sqrt(u * u + v * v) / 20 + (s.from ? dist(gate, s.from.kerb) / 40 + (s.from.corner ?? 0) : 0);
      // those of a raised one take long to look for: the cheapest places first, as below
      if (raised) { sites.push(s); continue; }
      for (const [i, arm] of arms.entries()) {
        let least = Infinity;
        for (const end of [1, -1] as const) least = Math.min(least, best(g, arm, i, lanePoint(s, 1, 0, end * HALL), { x: along.x * end, y: along.y * end }, end, 0, HOP, [0.35, 0.5])?.cost ?? Infinity);
        s.cost += least;
        if (least === Infinity) break;
      }
      if (s.cost < Infinity) sites.push(s);
    }
  }
  type Ranked = { s: Site; i: number };
  const byCost = (a: Ranked, b: Ranked): number => a.s.cost - b.s.cost || a.i - b.i, ranked = sites.map((s, i) => ({ s, i })).sort(byCost);
  const order = orders(m), likely = (raised ? cheapest(ranked) : ranked).map((x) => x.s);
  /** Those of them that cost the least with their lines, as many as are looked at closely: any other is given up as soon as it costs more than that. */
  function cheapest(all: Ranked[]): Ranked[] {
    const out: Ranked[] = [];
    for (const { s, i } of all) {
      const most = out.length < CLOSELY ? Infinity : out[CLOSELY - 1].s.cost + 1e-6, up = { city, z: landOf(s)[0] + HIGH };
      // no line costs less than the shortest there can be
      if (s.cost + (m * LEAST) / 100 > most) break;
      let cost = s.cost;
      for (let k = 0; k < m && cost < Infinity; k++) {
        let least = Infinity;
        const cap = most - cost - ((m - 1 - k) * LEAST) / 100;
        for (const end of [1, -1] as const) least = Math.min(least, best(g, arms[k], k, lanePoint(s, 1, 0, end * HALL), { x: s.along.x * end, y: s.along.y * end }, end, 0, HOP, [0.35, 0.5], up, Math.min(cap, least))?.cost ?? Infinity);
        cost += least;
      }
      if (cost === Infinity) continue;
      out.push({ s: { ...s, cost }, i });
      out.sort(byCost);
      if (out.length > CLOSELY) out.pop();
    }
    return out;
  }
  return (slope) => {
    let out: Plan | null = null, tried = 0;
    for (const s of likely) {
      const [high, low] = landOf(s);
      // the places too steep to be levelled do not count
      if (slope && high - low > STEEP) continue;
      if (++tried > CLOSELY) break;
      if (!slope && !raised && high - low > LEVEL) continue;
      const z = high + HIGH, up = raised ? { city, z } : undefined;
      let here: Plan | null = null;
      const base = dist(s.at, n) / 20 + (s.from ? dist(hallPoint({ ...s.at, hall: { along: s.along } as never }, 0, s.side * (frontAt(m, raised) + ramp)), s.from.kerb) / 40 + (s.from.corner ?? 0) : 0);
      const ways = arms.map((arm, i) => Array.from({ length: m }, (_, lane) => ([1, -1] as const).map((end) => best(g, arm, i, lanePoint(s, m, lane, end * HALL), { x: s.along.x * end, y: s.along.y * end }, end, lane, HOP, [0.35, 0.5], up))));
      for (const o of order) for (let ends = 0; ends < 1 << m; ends++) {
        const curves = o.map((i, lane) => ways[i][lane][(ends >> lane) & 1]);
        if (curves.some((c) => !c)) continue;
        const cost = (curves as Curve[]).reduce((t, c) => t + c.cost, base);
        if ((!here || cost < here.cost) && (!out || cost < out.cost) && apart(arms, s, curves as Curve[], ramp)) here = { ...s, cost, curves: curves as Curve[], ...(raised ? { z } : {}) };
      }
      if (here && slope) {
        // a middle height, or a little off it if that does not go
        let grades: Grade[] | null = null;
        for (const off of [0, -0.75, 0.75, -1.5, 1.5]) if (Math.abs(off) * 2 <= high - low) grades ??= gradesOf(city, g, arms, here, (high + low) / 2 + off, door);
        here = grades && { ...here, grades };
      }
      if (here) out = here;
    }
    return out;
  };
}

/** The points of a path further along it than `from`, up to `to` (m). */
const cut = (pts: Vec2[], from: number, to = Infinity): Vec2[] => {
  let s = 0;
  const out: Vec2[] = [];
  pts.forEach((p, i) => { if (i) s += dist(pts[i - 1], p); if (s > from + 0.5 && s < to + 0.01) out.push(p); });
  return out;
};

/** The shortest way by road from a junction to a place `along` an edge, without that place itself; none if it is over FAR metres. */
function routeTo(city: City, start: number | undefined, edge: GEdge, along: number): Vec2[] {
  if (start === undefined) return [];
  const FAR = 600, at = new Map<number, GEdge[]>(), done = new Set<number>(), from = new Map<number, { d: number; by: GEdge | null; prev: number }>([[start, { d: 0, by: null, prev: -1 }]]);
  const home = city.roads.nodes.find((q) => q.id === start)!;
  for (const e of city.roads.edges) if (dist(e.pts[0], home) < FAR || dist(e.pts[e.pts.length - 1], home) < FAR) for (const id of [e.a, e.b]) { const l = at.get(id); if (l) l.push(e); else at.set(id, [e]); }
  for (;;) {
    let id = -1, least = FAR;
    for (const [k, v] of from) if (!done.has(k) && (v.d < least || (v.d === least && k < id))) { least = v.d; id = k; }
    if (id < 0) break;
    done.add(id);
    for (const e of at.get(id) ?? []) {
      const to = e.a === id ? e.b : e.a, d = least + polylineLength(e.pts), old = from.get(to);
      if (!old || d < old.d) from.set(to, { d, by: e, prev: id });
    }
  }
  const total = polylineLength(edge.pts), a = (from.get(edge.a)?.d ?? Infinity) + along, b = (from.get(edge.b)?.d ?? Infinity) + total - along;
  if (a === Infinity && b === Infinity) return [];
  const last = a <= b ? cut(edge.pts, -1, along - 0.5) : cut([...edge.pts].reverse(), -1, total - along - 0.5), out: Vec2[][] = [last];
  for (let id = a <= b ? edge.a : edge.b; id !== start;) { const f = from.get(id)!; out.push(f.by!.b === id ? f.by!.pts : [...f.by!.pts].reverse()); id = f.prev; }
  return out.reverse().flat().filter((p, i, l) => !i || dist(p, l[i - 1]) > 0.01);
}

/** The streets, without the bridges that now have nothing to go over: their railway has been moved, or goes over them. */
function grounded(city: City, rail: Rail, roads: GEdge[]): GEdge[] {
  if (!rail.nodes.some((n) => n.hall?.up)) return roads;
  const laid: City = { ...city, rail }, was = new Map(city.rail.edges.map((e) => [e.id, e])), changed = new Set(rail.edges.filter((e) => was.get(e.id) !== e || riseAt(laid, e, 0) > 0 || riseAt(laid, e, polylineLength(e.pts)) > 0).map((e) => e.id));
  const kept = new Set(rail.edges.map((e) => e.id)), old = city.rail.edges.filter((e) => !e.tunnel && (changed.has(e.id) || !kept.has(e.id)));
  const over = (r: GEdge, e: RailEdge, low: (s: number) => boolean): boolean => {
    const a = bbox(r.pts), b = bbox(e.pts);
    if (a.minX > b.maxX || a.maxX < b.minX || a.minY > b.maxY || a.maxY < b.minY) return false;
    const long = polylineLength(r.pts);
    for (let d = 0; d <= long; d += 1) { const q = projectToPolyline(e.pts, pointAtChainage(r.pts, d).pt); if (q.dist < RAIL_CLEAR && low(q.s)) return true; }
    return false;
  };
  const wet = (r: GEdge): boolean => { for (let d = 0, l = polylineLength(r.pts); d <= l; d += 2) { const p = pointAtChainage(r.pts, d).pt; if (city.water.some((w) => inShape(w.polygon, p))) return true; } return false; };
  return roads.map((r) => (r.bridge && old.some((e) => over(r, e, () => true)) && !rail.edges.some((e) => !e.tunnel && over(r, e, (s) => riseAt(laid, e, s) < 1)) && !wet(r) ? { ...r, bridge: false } : r));
}

/** With the stairs down to sunk stations, and the paths laid again that led nowhere. */
function settled(city: City): Omit<Relaid, 'swaps'> {
  const { rail, roads } = addStairs(city);
  return { rail, ...movePaths({ ...city, rail, roads }) };
}

/** The railway with every such station that there is room for laid out properly, and what paths along it have to change. */
export function relay(city: City): Relaid {
  const at = new Map<number, RailEdge[]>(), nodes = new Map(city.rail.nodes.map((n) => [n.id, n]));
  for (const e of [...city.rail.edges].sort((a, b) => a.id - b.id)) for (const id of [e.a, e.b]) { const l = at.get(id); if (l) l.push(e); else at.set(id, [e]); }
  /** The way to each station from the streets, where that is a path that ends there. */
  const ends = new Map<number, number>(), doors = new Map<number, number>(), near = new Map<number, number>(), places = new Map(city.roads.nodes.map((n) => [n.id, n]));
  for (const e of city.roads.edges) for (const id of [e.a, e.b]) ends.set(id, e.cls === 'footpath' && !ends.has(id) ? 1 : 2);
  for (const t of city.transfers) if (t.kind === 'station_entrance' && t.railNode !== undefined) {
    if (ends.get(t.roadNode) === 1 && !doors.has(t.railNode)) doors.set(t.railNode, t.roadNode);
    if (!near.has(t.railNode)) near.set(t.railNode, t.roadNode);
  }
  const more: City['roads'] = { nodes: [], edges: [] };
  let nextNode = city.roads.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1, nextEdge = city.roads.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
  const edges = new Map(city.rail.edges.map((e) => [e.id, e])), moved = new Map<number, RailNode | null>(), swaps: Swap[] = [];
  for (const n of [...city.rail.nodes].sort((a, b) => a.id - b.id)) {
    if (!n.station || n.station.underground) continue;
    // every line ends here
    if (city.rail.lines.some((l) => l.nodeIds.includes(n.id) && l.nodeIds[0] !== n.id && l.nodeIds[l.nodeIds.length - 1] !== n.id)) continue;
    const door = places.get(doors.get(n.id) ?? -1) ?? null;
    const own = at.get(n.id) ?? [];
    if (own.length < 2 || own.length > 4 || own.some((e) => e.tunnel || e.bridge || e.a === e.b)) continue;
    let arms = armsOf(city, n, at, nodes);
    if (!arms.some((a, i) => arms.some((b, j) => j < i && Math.abs(a.dir.x * b.dir.x + a.dir.y * b.dir.y) < IN_LINE))) continue;
    // one laid already has the use of a line between the two
    if (arms.some((a) => a.edges.some((e) => edges.get(e.id) !== e))) continue;
    const byDoor = door && planOf(city, n, door, arms);
    let plan = byDoor && byDoor(false);
    if (!plan) { const byStreet = planOf(city, n, null, arms); plan = byStreet(false) ?? (byDoor && byDoor(true)) ?? byStreet(true); }
    // where there is no room for that on the ground it is raised over the streets
    if (!plan) { arms = armsOf(city, n, at, nodes, MOST_UP); if (!arms.some((a) => a.edges.some((e) => edges.get(e.id) !== e))) plan = planOf(city, n, null, arms, true)(false); }
    if (!plan) continue;
    const rises: Rise[] = [];
    const hall: RailNode = { ...n, x: plan.at.x, y: plan.at.y, hall: { along: plan.along, side: plan.side, plan: [], gate: plan.at, way: [], lanes: plan.curves.map((c) => ({ edge: arms[c.arm].edges[0].id, end: c.end })), ...(plan.grades ? { grades: plan.grades } : {}), ...(plan.z !== undefined ? { up: { stairs: plan.stairs!, far: 0, z: plan.z, rises } } : {}) } };
    const made: City = plan.grades ? { ...city, rail: { ...city.rail, nodes: [hall] } } : city;
    if (hall.hall!.up) hall.hall!.up.far = entranceOf(made, hall).far;
    hall.hall!.plan = hallPlan(hall);
    hall.hall!.gate = hallGate(hall);
    moved.set(n.id, hall);
    const spots = new Map<string, number>(), spot = (key: string, p: Vec2): number => { let id = spots.get(key); if (id === undefined) { id = nextNode++; spots.set(key, id); more.nodes.push({ id, x: p.x, y: p.y }); } return id; };
    const { gate } = hall.hall!;
    if (plan.from) {
      const { edge, s: along, mid, kerb: at } = plan.from;
      more.edges.push({ id: nextEdge++, a: spot('kerb', at), b: spot('ramp', gate), pts: [at, gate], cls: 'footpath', width: 3, bridge: false, meets: { edge: edge.id, s: along } });
      hall.hall!.way = [...routeTo(city, near.get(n.id), edge, along), mid, at, gate];
    } else {
      more.edges.push({ id: nextEdge++, a: door!.id, b: spot('ramp', gate), pts: [{ x: door!.x, y: door!.y }, gate], cls: 'footpath', width: 3, bridge: false });
      hall.hall!.way = [gate];
    }
    for (const w of hallWays(made, hall)) more.edges.push({ id: nextEdge++, a: spot(w.a, w.pts[0]), b: spot(w.b, w.pts[w.pts.length - 1]), pts: w.pts, cls: 'footpath', width: 3, bridge: false, within: { name: n.station.name, level: w.level } });
    for (const c of plan.curves) {
      const arm = arms[c.arm], k = edgeAt(arm, c.upTo), last = arm.edges[k];
      const track = [lanePoint(plan, arms.length, c.lane, -c.end * HALL), lanePoint(plan, arms.length, c.lane, 0), ...c.pts];
      swaps.push({ way: arm.pts, upTo: c.upTo, pts: track });
      const to = (i: number): number => { let id = n.id; for (let j = 0; j <= i; j++) id = arm.edges[j].a === id ? arm.edges[j].b : arm.edges[j].a; return id; };
      const onward = cut(arm.pts, c.upTo, arm.starts[k] + polylineLength(last.pts));
      const lay = (e: RailEdge, a: number, b: number, pts: Vec2[], bridge: boolean): void => { edges.set(e.id, { ...e, a, b, pts, bridge }); };
      // the edges between the first and those that are laid again go, and the points between them
      const kept = !c.wet ? 0 : last.bridge ? 1 : 2, gone = k - kept;
      for (let i = kept ? 1 : 0; i < gone + (kept ? 1 : 0); i++) edges.delete(arm.edges[i].id);
      for (let i = 0; i < gone; i++) moved.set(to(i), null);
      const shore = (i: number, at: number): number => { const q = nodes.get(to(i))!; moved.set(q.id, { ...q, x: track[at].x, y: track[at].y }); return q.id; };
      if (!c.wet) {
        lay(last, n.id, to(k), [...track, ...onward], false);
        moved.get(n.id)!.hall!.lanes[c.lane].edge = last.id;
        if (c.climb) {
          // the way down may go on along the edges after that
          let gone = -2 * HALL, node = n.id;
          for (let j = k; j < arm.edges.length && gone < c.climb.flat + c.climb.long; j++) {
            const e = edges.get(arm.edges[j].id)!, long = polylineLength(e.pts), from = j === k ? n.id : node, dir = e.a === from ? 1 : -1;
            rises.push({ edge: e.id, at: dir > 0 ? gone : gone + long, dir, ...c.climb });
            gone += long; node = e.a === from ? e.b : e.a;
          }
        }
        continue;
      }
      // on the ground to the water, and by a bridge from there
      const from = 2 + c.wet[0] - 1, a = shore(k - kept, from), over = arm.edges[k - kept + 1];
      lay(arm.edges[0], n.id, a, track.slice(0, from + 1), false);
      if (last.bridge) { lay(last, a, to(k), [...track.slice(from), ...onward], true); continue; }
      const till = 2 + c.wet[1] + 1, b = shore(k - 1, till);
      lay(over, a, b, track.slice(from, till + 1), true);
      lay(last, b, to(k), [...track.slice(till), ...onward], false);
    }
  }
  if (!swaps.length) return { ...settled(city), swaps };
  const rail: Rail = {
      nodes: city.rail.nodes.flatMap((n) => { const m = moved.get(n.id); return m === null ? [] : [m ?? n]; }),
      edges: city.rail.edges.flatMap((e) => edges.get(e.id) ?? []),
      lines: city.rail.lines.map((l) => ({ ...l, nodeIds: l.nodeIds.filter((id) => moved.get(id) !== null) })),
    }, roads: City['roads'] = { nodes: [...city.roads.nodes, ...more.nodes], edges: [...city.roads.edges, ...more.edges] };
  const before: City = { ...city, rail, roads: { ...roads, edges: grounded(city, rail, roads.edges) } }, after: City = { ...before, rail: { ...rail, nodes: addDepots(before) } };
  // a depot lies well away from any station: it makes no difference to where the railway goes down
  shareCuttings(before, after);
  return { ...settled(after), swaps };
}

/** Where a place on the map was as generated: only the middle of a station that is laid out afresh is somewhere else. */
export function madeAt(p: Vec2, made: City, laid: City['rail']): Vec2 {
  const n = laid.nodes.find((q) => q.hall && dist(q, p) < 0.01), m = n && made.rail.nodes.find((q) => q.id === n.id);
  return m ? { x: m.x, y: m.y } : p;
}

/** A walk to where such a station was, led to its doors and in, without going anywhere only to turn back. Any other is left alone. */
export function wayIn(path: Vec2[], to: Vec2, laid: City['rail']): Vec2[] {
  const n = laid.nodes.find((q) => q.hall && dist(q, to) < 0.01);
  if (!n || !path.length) return path;
  const out = [...path];
  for (const p of [...n.hall!.way, { x: n.x, y: n.y }]) {
    if (dist(out[out.length - 1], p) < 0.01) continue;
    if (out.length > 1 && dist(out[out.length - 2], p) < 0.01) out.pop(); else out.push(p);
  }
  return out;
}

/** A journey planned on the city as generated, from and to these places on the map, as it is drawn there. */
export function relayJourney(j: Journey, from: Vec2, to: Vec2, { rail, swaps, moved }: Pick<Relaid, 'rail' | 'swaps' | 'moved'>): Journey {
  const halls = new Map(rail.nodes.flatMap((n) => (n.hall ? [[`r${n.id}`, { x: n.x, y: n.y }]] : []))), moves = j.legs.filter((l) => l.kind !== 'wait');
  return {
    ...j,
    legs: j.legs.map((l) => {
      if (l.kind === 'ride') return { ...l, path: relayPath([...l.path], swaps) };
      if (l.kind !== 'walk') return l;
      const k = moves.indexOf(l), before = moves[k - 1], after = moves[k + 1];
      const start = before?.kind === 'ride' ? halls.get(before.alight) : before ? undefined : from, end = after?.kind === 'ride' ? halls.get(after.board) : after ? undefined : to;
      const walked = rewalk(l.path, moved), path = end ? wayIn(walked, end, rail) : walked;
      return { ...l, path: start ? wayIn([...path].reverse(), start, rail).reverse() : path };
    }),
  };
}

/** A path along the railway as it was generated, from a station's old place or to it, led by the tracks as they are laid. */
export function relayPath(path: Vec2[], swaps: Swap[]): Vec2[] {
  const start = (p: Vec2[]): Vec2[] => {
    if (p.length < 2) return p;
    const s = swaps.find(({ way }) => dist(way[0], p[0]) < 0.01 && dist(way[1], p[1]) < 0.01);
    return s ? [...s.pts, ...cut(p, s.upTo)] : p;
  };
  return start(start(path).reverse()).reverse();
}

export const relayTransit = (t: TransitNetwork, swaps: Swap[]): TransitNetwork =>
  (swaps.length ? { ...t, routes: t.routes.map((r) => (r.mode === 'rail' ? { ...r, track: relayPath([...r.track], swaps) } : r)) } : t);
