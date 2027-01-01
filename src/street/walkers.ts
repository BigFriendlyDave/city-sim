// The people in the streets: who comes out of which door when, and the way each takes along the pavements to another, or
// first through a park. It follows from the city and the time alone. Some stop at a shop window, or sit down on a bench. They keep to one side of the street, as buildings are on their left or their
// right all the way: at a corner they turn with it, or cross the mouth of the street there and go on.
import { bbox, dist, dot, cross, lerp, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import type { City, GEdge, Plot, RailEdge } from '../model/types';
import { riseAt } from './cuttings';
import { beforeTrack } from './islands';
import { furnitureOf, tramAlong } from './furniture';
import type { World } from './greenery';
import { frontNormal } from './looks';
import { inBox } from './near';

/** A door that people use, and where along which side of its road it is (+ is where the road's own offsets are +); `climb` is what its steps rise, over `run` (m). */
export interface Doorstep { id: string; type: Plot['type']; at: Vec2; out: Vec2; edge: number; s: number; side: 1 | -1; climb: number; run: number }
/** The way someone takes: `at` is how far along each point is (m), `on` the road by which each piece of it lies, and `wall` whether the buildings are on their right (1) or left (-1). `from` or `to` is null where that is a train or a tram, and `level` the height of each point that is not on a road's own ground. */
export interface Way { pts: Vec2[]; at: number[]; on: number[]; length: number; from: Doorstep | null; to: Doorstep | null; wall: 1 | -1; stops: Stop[]; level?: (number | null)[] }
/** Where someone stands or sits for a while: how far along their way, for how long (s), and facing where; `seat` is the place they sit down at, and `other` the other end of the bench, if that one is taken. */
export interface Stop { at: number; secs: number; facing: Vec2; seat?: Vec2; other?: Vec2 }
/** The trains' time (s), the minute of the day, and whether that runs on with it or stands still, as in a case. */
export interface Now { t: number; minute: number; runs: boolean }
/** Someone walking: from when (s), how fast (m/s). `seed` is for how they look. */
export interface Walker { id: string; seed: number; start: number; pace: number; way: Way }

/** The times that people set out are drawn up for so many seconds at once. */
const SPELL = 300;
/** They walk between these, and no way is longer than the last (m). */
const NEAREST = 40, FURTHEST = 150, LONGEST = 210;
export const SLOW = 1.05, FAST = 1.6;
/** So many of those who pass shops on the side by the windows stop at one, for so long (s); its door is so far to one side (m). */
const WINDOW = 0.8, LOOKS = [7, 28] as const, BY_DOOR = [1.5, 2.3] as const;
/** Nobody is out in the streets for longer than this (s). */
const LASTS = LONGEST / SLOW + LOOKS[1];
/** A walk through a park goes no further along its paths than this, turning back if it must (m), after so far from a door and before so far to one. */
const PARK = 620, TO_PARK = [15, 70] as const;
/** Who passes benches sits down on one this often, for so long (s), this far from its middle (m). */
const SITS = 0.65, SITTING = [60, 330] as const, SEAT = 0.42;
/** How many people an hour go into a park at each of its ends, and how many spells ago the last of those still there can have set out. */
const STROLLS = 40, SPELLS_BACK = 6;
/** How far across the pavement from the kerb they go: next to the buildings if those are on their left, or else further out. */
export const INNER = [0.76, 0.84] as const, OUTER = [0.51, 0.56] as const;
/** They keep so far from walls, some of which stand forward over the pavement, but no nearer to the kerb than the lamps and bins let them (m). */
const WALL = 0.32, FROM_KERB = 0.85, SHOULDER = 0.22;
/** A door is no further from its road than this, and no higher over the ground without steps (m). */
const DOOR_FAR = 25, DOOR_STEP = 0.2;
/** A street is crossed no further than this from the junction, as cars stand beyond (m), and a corner is no further off. */
const CROSS_WITHIN = 7, CORNER_FAR = 20;
/** Two roads that go on nearly straight have no corner between them. */
const STRAIGHT = 0.3;

/** How many people come out of a door in an hour when it is busiest. */
const LEAVE: Partial<Record<Plot['type'], number>> = {
  shop: 95, shop_with_flats: 75, shopping_centre: 260, office: 55, tenement: 34, tower: 80, terrace: 11, semi: 10, detached: 8, villa: 8,
};
const LEAVE_OTHER = 14;
/** So many times as many in the streets of a shopping area. */
export const SHOPPING = { hub: 2.5, high_street: 2, parade: 1.3 } as const;
/** How busy each kind of place is through the day, against its busiest: at these hours, and evenly between them. */
const DAYS = {
  home: [[0, 0.03], [5, 0.03], [6.5, 0.4], [8, 1], [9.2, 0.75], [10.5, 0.55], [15, 0.65], [17.3, 1], [19, 0.7], [21, 0.4], [23, 0.15], [24, 0.03]],
  shop: [[0, 0.02], [6, 0.02], [8.5, 0.35], [11, 0.85], [13, 1], [16.5, 0.95], [18, 0.6], [19.5, 0.2], [22, 0.08], [24, 0.02]],
  office: [[0, 0.01], [6.5, 0.02], [8.5, 0.8], [10, 0.3], [12, 0.6], [13, 1], [14.2, 0.35], [16.3, 0.4], [17.3, 1], [18.5, 0.3], [20, 0.05], [24, 0.01]],
  ride: [[0, 0.02], [5, 0.04], [7, 0.6], [8.2, 1], [9.5, 0.55], [12, 0.5], [15, 0.6], [17.3, 1], [19, 0.55], [22, 0.25], [24, 0.05]],
  park: [[0, 0], [5.5, 0.02], [8, 0.35], [11, 0.7], [14, 1], [17, 0.85], [20, 0.4], [22, 0.05], [24, 0]],
} as const;
const KIND: Partial<Record<Plot['type'], keyof typeof DAYS>> = { tenement: 'home', tower: 'home', terrace: 'home', semi: 'home', detached: 'home', villa: 'home', shop: 'shop', shop_with_flats: 'shop', shopping_centre: 'shop' };
/** How busy a kind of place is at a minute of the day, from 0 to 1. */
export function busy(kind: keyof typeof DAYS, minute: number): number {
  const h = (((minute % 1440) + 1440) % 1440) / 60, l = DAYS[kind], i = l.findIndex(([at], k) => k > 0 && h < at), [h0, b0] = l[i - 1], [h1, b1] = l[i];
  return b0 + ((b1 - b0) * (h - h0)) / (h1 - h0);
}
/** Shops and offices are open between these minutes of the day, and nobody goes into one otherwise. */
export const OPEN = [450, 1170] as const;
const WINDOWS = new Set<Plot['type']>(['shop', 'shop_with_flats', 'shopping_centre']);

/** A road as it leaves a junction; `out` is whether it starts there. */
export interface Arm { e: GEdge; out: boolean; dir: Vec2; total: number }
export interface Cache {
  transit: City['transit'];
  /** The roads at each junction in turn round it, or null where nobody goes. */
  arms: Map<number, Arm[] | null>;
  at: Map<number, GEdge[]>;
  edges: Map<number, GEdge>;
  steps: Map<number, Doorstep[]>;
  open: Map<number, boolean>;
  /** From the middle of each road to the nearest wall on its - side and its + side. */
  walls: Map<number, [number, number]>;
  spells: Map<string, Setting[]>;
  /** The same for all the doors of each road, by spell and then by road. */
  roads: Map<number, Map<number, Setting[]>>;
  /** The paths at each junction, and the ends of those through each park, with the ground they are on. */
  paths: Map<number, GEdge[]>;
  /** How many times as busy as others the shopping streets are. */
  busier: Map<string, number>;
  parks: { ends: number[]; box: BBox }[];
  ways: Map<string, Walker | null>;
}
/** Someone who may set out, from a door or into a park at one of its ends: they do if it is as busy as `if`. */
interface Setting { id: string; start: number; from: Doorstep | number; if: number }

const caches = new WeakMap<City, Cache>();
export function cacheOf(w: World): Cache {
  let c = caches.get(w.city);
  if (!c || c.transit !== w.city.transit) {
    const at = new Map<number, GEdge[]>();
    for (const e of w.city.roads.edges) if (e.cls !== 'footpath') for (const n of e.a === e.b ? [e.a, e.a] : [e.a, e.b]) { const l = at.get(n); if (l) l.push(e); else at.set(n, [e]); }
    c = { transit: w.city.transit, arms: new Map(), at, edges: new Map(w.city.roads.edges.map((e) => [e.id, e])), steps: new Map(), open: new Map(), walls: new Map(), spells: new Map(), roads: new Map(), ...parksOf(w), busier: new Map(w.city.shopping.slice().sort((a, b) => SHOPPING[a.kind] - SHOPPING[b.kind] || (a.id < b.id ? -1 : 1)).flatMap((a) => a.streetIds.map((id): [string, number] => [id, SHOPPING[a.kind]]))), ways: new Map() };
    caches.set(w.city, c);
  }
  return c;
}

/** The paths people walk on, and what is joined up by them. */
function parksOf(w: World): Pick<Cache, 'paths' | 'parks'> {
  const paths = new Map<number, GEdge[]>(), parks: Cache['parks'] = [], seen = new Set<number>(), streets = new Set<number>();
  for (const e of w.city.roads.edges) {
    if (e.cls !== 'footpath') { streets.add(e.a); streets.add(e.b); continue; }
    if (e.within || e.meets || e.a === e.b || (!e.bridge && [...w.rail.query(bbox(e.pts))].some((r) => levelWith(w, e.pts, r)))) continue;
    for (const n of [e.a, e.b]) { const l = paths.get(n); if (l) l.push(e); else paths.set(n, [e]); }
  }
  for (const first of paths.keys()) {
    if (seen.has(first)) continue;
    const todo = [first], pts: Vec2[] = [], ends: number[] = [];
    seen.add(first);
    for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
      if (streets.has(n)) ends.push(n);
      for (const e of paths.get(n)!) { pts.push(...e.pts); for (const o of [e.a, e.b]) if (!seen.has(o)) { seen.add(o); todo.push(o); } }
    }
    if (ends.length) parks.push({ ends: ends.sort((a, b) => a - b), box: bbox(pts) });
  }
  return { paths, parks };
}

const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const pavementOf = (w: World, e: GEdge): number => w.reach(e) - e.width / 2;
export const crossing = (a: Vec2[], b: Vec2[]): boolean => a.some((p, i) => i > 0 && b.some((q, k) => k > 0 && segIntersect(a[i - 1], p, b[k - 1], q) !== null));

/** A railway this far over a street or a path is no crossing (m). */
const OVERHEAD = 3.3;
/** Whether a railway crosses a way on the level. */
export function levelWith(w: World, pts: Vec2[], r: RailEdge): boolean {
  if (r.tunnel || r.bridge) return false;
  return pts.some((p, i) => i > 0 && r.pts.some((q, k) => {
    const x = k > 0 ? segIntersect(pts[i - 1], p, r.pts[k - 1], q) : null;
    return x !== null && riseAt(w.city, r, projectToPolyline(r.pts, x.pt).s) < OVERHEAD && !beforeTrack(w, r, x.pt);
  }));
}

/** Whether people walk along a road: it has pavements, and no railway crosses it on the level. */
function openTo(w: World, c: Cache, e: GEdge): boolean {
  let o = c.open.get(e.id);
  if (o === undefined) {
    o = pavementOf(w, e) > 0 && e.a !== e.b && (e.bridge || [...w.rail.query(bbox(e.pts))].every((r) => !levelWith(w, e.pts, r)));
    c.open.set(e.id, o);
  }
  return o;
}

/** How far from the middle of a road the nearest wall on one side of it is. */
function wallOf(w: World, c: Cache, e: GEdge, side: 1 | -1): number {
  let l = c.walls.get(e.id);
  if (!l) {
    c.walls.set(e.id, (l = [Infinity, Infinity]));
    const b = bbox(e.pts), r = w.reach(e);
    for (const p of w.plots.query({ minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r })) for (const q of p.footprint) {
      const on = projectToPolyline(e.pts, q), k = on.side === 1 ? 0 : 1;
      if (on.dist < l[k] && on.dist > e.width / 2) l[k] = on.dist;
    }
    // where the road bends towards a long wall
    e.pts.slice(1, -1).forEach((q, i) => {
      for (const p of w.plots.query({ minX: q.x - r, minY: q.y - r, maxX: q.x + r, maxY: q.y + r })) {
        const ring = [...p.footprint, p.footprint[0]], d = projectToPolyline(ring, q).dist, k = cross({ x: e.pts[i + 2].x - e.pts[i].x, y: e.pts[i + 2].y - e.pts[i].y }, { x: p.footprint[0].x - q.x, y: p.footprint[0].y - q.y }) < 0 ? 0 : 1;
        if (d < l![k] && d > e.width / 2) l![k] = d;
      }
    });
  }
  return l[side > 0 ? 1 : 0];
}
/** How far from the middle of a road people walk on one side of it, `share` of the way over its pavement if there is room. */
export function laneOf(w: World, c: Cache, e: GEdge, side: 1 | -1, share: number): number {
  const kerb = e.width / 2, wish = pavementOf(w, e) * share;
  return kerb + Math.min(wish, Math.max(Math.min(FROM_KERB, wish), wallOf(w, c, e, side) - WALL - kerb));
}
/** Whether there is room to walk along one side of a road: here and there a wall takes up its pavement. */
export const roomBy = (w: World, c: Cache, e: GEdge, side: 1 | -1): boolean => openTo(w, c, e) && wallOf(w, c, e, side) - laneOf(w, c, e, side, OUTER[0]) >= SHOULDER;

/** Which half of the turn from +x a direction is in, for putting directions in order round a point. */
const half = (d: Vec2): number => (d.y > 0 || (d.y === 0 && d.x > 0) ? 0 : 1);
export function armsAt(w: World, c: Cache, node: number): Arm[] | null {
  let l = c.arms.get(node);
  if (l !== undefined) return l;
  l = (c.at.get(node) ?? []).map((e): Arm => {
    const total = polylineLength(e.pts), out = e.a === node, from = out ? e.pts[0] : e.pts[e.pts.length - 1], near = Math.min(6, total);
    const p = pointAtChainage(e.pts, out ? near : total - near).pt, d = dist(from, p) || 1;
    return { e, out, dir: { x: (p.x - from.x) / d, y: (p.y - from.y) / d }, total };
  }).sort((a, b) => half(a.dir) - half(b.dir) || -cross(a.dir, b.dir) || a.e.id - b.e.id);
  if (l.some((a) => a.e.cls === 'motorway' || a.e.a === a.e.b)) l = null;
  c.arms.set(node, l);
  return l;
}

/** The corner between the road `a` and the next one round, so far from the middle of each; null if there is none to stand at. */
function cornerOf(node: Vec2, a: Arm, b: Arm, ha: number, hb: number): Vec2 | null {
  const k = cross(a.dir, b.dir);
  if (Math.abs(k) < STRAIGHT) {
    if (dot(a.dir, b.dir) > 0) return null;
    // past where a wall stands forward; but on the pavement of the wider road
    const h = a.e.width === b.e.width ? Math.min(ha, hb) : Math.max(ha, hb), n = { x: -a.dir.y + b.dir.y, y: a.dir.x - b.dir.x }, l = Math.sqrt(n.x * n.x + n.y * n.y);
    return { x: node.x + (n.x / l) * h, y: node.y + (n.y / l) * h };
  }
  const p = { x: node.x + (a.dir.x * hb + b.dir.x * ha) / k, y: node.y + (a.dir.y * hb + b.dir.y * ha) / k };
  return dist(p, node) > CORNER_FAR ? null : p;
}

/** The point beside a road, `off` from its middle: + is on the right of whoever goes along it, as y points south. */
export function besideRoad(e: GEdge, s: number, off: number): Vec2 {
  const { pt, dir } = pointAtChainage(e.pts, s);
  return { x: pt.x - dir.y * off, y: pt.y + dir.x * off };
}
/** The points beside a road's own bends between two places along it, in the order they are passed. */
export function bends(e: GEdge, s0: number, s1: number, off: number): Vec2[] {
  const out: Vec2[] = [], lo = Math.min(s0, s1) + 0.5, hi = Math.max(s0, s1) - 0.5;
  let s = 0;
  for (let i = 1; i + 1 < e.pts.length; i++) {
    const [p, q, r] = [e.pts[i - 1], e.pts[i], e.pts[i + 1]], a = dist(p, q), b = dist(q, r);
    s += a;
    if (s < lo || s > hi || a === 0 || b === 0) continue;
    const u = { x: -(q.y - p.y) / a, y: (q.x - p.x) / a }, v = { x: -(r.y - q.y) / b, y: (r.x - q.x) / b }, k = 1 + dot(u, v);
    out.push(k < 0.3 ? { x: q.x + u.x * off, y: q.y + u.y * off } : { x: q.x + ((u.x + v.x) / k) * off, y: q.y + ((u.y + v.y) / k) * off });
  }
  return s0 <= s1 ? out : out.reverse();
}

/** The doors along a road that people use, from its start. */
export function doorstepsOf(w: World, e: GEdge): Doorstep[] {
  const c = cacheOf(w);
  let out = c.steps.get(e.id);
  if (out) return out;
  out = [];
  c.steps.set(e.id, out);
  if (e.streetId === undefined || e.bridge || !openTo(w, c, e)) return out;
  const b = bbox(e.pts), total = polylineLength(e.pts), reach = w.reach(e);
  const box = { minX: b.minX - DOOR_FAR, minY: b.minY - DOOR_FAR, maxX: b.maxX + DOOR_FAR, maxY: b.maxY + DOOR_FAR };
  for (const p of w.plots.query(box)) {
    if (p.streetId !== e.streetId || projectToPolyline(e.pts, p.footprint[0]).dist > DOOR_FAR + 20) continue;
    const s = w.stand(p), dir = frontNormal(p.footprint);
    s?.doors.forEach((d, i) => {
      const on = projectToPolyline(e.pts, d.at), side = on.side === 1 ? -1 : 1, flight = s.steps.find((x) => x.at === d.at), climb = flight ? flight.count * flight.rise : 0;
      if (on.s < 1 || on.s > total - 1 || on.dist > reach + DOOR_FAR || on.dist < reach - 0.3 || (!flight && s.floor - d.z > DOOR_STEP)) return;
      const foot = pointAtChainage(e.pts, on.s).pt;
      // it faces its road, with nothing else between
      if (dot(dir, { x: foot.x - d.at.x, y: foot.y - d.at.y }) < on.dist * 0.9) return;
      const start = { x: d.at.x + dir.x * 0.3, y: d.at.y + dir.y * 0.3 };
      for (const q of w.plots.query(around(d.at, DOOR_FAR))) if (q !== p && crossing([start, foot], [...q.footprint, q.footprint[0]])) return;
      for (const o of w.roads.query(around(d.at, DOOR_FAR))) if (o !== e && o.cls !== 'footpath' && projectToPolyline(o.pts, d.at).dist < on.dist) return;
      if (!roomBy(w, c, e, side)) return;
      out!.push({ id: `${p.id}/${i}`, type: p.type, at: d.at, out: dir, edge: e.id, s: on.s, side, climb, run: flight ? flight.count * flight.tread : 0 });
    });
  }
  return out.sort((a, b2) => a.s - b2.s || (a.id < b2.id ? -1 : 1));
}

/** Where the way out of a door meets the line people walk, `off` from the middle of the road. */
function threshold(e: GEdge, d: Doorstep, off: number): Vec2 {
  let k = 0;
  for (let i = 0; i < 4; i++) k += projectToPolyline(e.pts, { x: d.at.x + d.out.x * k, y: d.at.y + d.out.y * k }).dist - off;
  return { x: d.at.x + d.out.x * k, y: d.at.y + d.out.y * k };
}

/** A way as it is made: its points so far, the road of each piece, its length, and the shops and benches passed. */
export interface Trail { pts: Vec2[]; on: number[]; gone: number; shops: { door: Doorstep; by: Vec2 }[]; benches: { at: Vec2; facing: Vec2; by: Vec2 }[] }
export const trailFrom = (p: Vec2): Trail => ({ pts: [p], on: [], gone: 0, shops: [], benches: [] });
const go = (t: Trail, p: Vec2, edge: number): void => { t.gone += dist(t.pts[t.pts.length - 1], p); t.pts.push(p); t.on.push(edge); };
/** Beside a road: on its + or - side, going along it or back, from so far along. */
export interface Beside { e: GEdge; side: 1 | -1; ahead: boolean; s: number }
/** Whether the buildings are on one's left: the + side of a road is on the right of whoever goes along it, as y points south. */
export const onLeft = ({ side, ahead }: Beside): boolean => (side < 0) === ahead;
/** The corner from an arm to the next one round, on the line people walk. */
const between = (w: World, c: Cache, node: Vec2, a: Arm, b: Arm, share: number): Vec2 | null => cornerOf(node, a, b, laneOf(w, c, a.e, a.out ? 1 : -1, share), laneOf(w, c, b.e, b.out ? -1 : 1, share));

/** Goes on along the pavements to the first door after `wish` metres, but not `not`'s; the door, or null if none is found within `most`. */
export function toDoor(w: World, c: Cache, t: Trail, from: Beside, share: number, wish: number, most: number, not: Doorstep | null, late: boolean, rng: Rng): Doorstep | null {
  let { e, side, ahead, s } = from;
  for (let turns = 0; turns < 8; turns++) {
    const total = polylineLength(e.pts), lane = laneOf(w, c, e, side, share), off = side * lane;
    const past = doorstepsOf(w, e).filter((d) => d.side === side && (ahead ? d.s > s + 3 : d.s < s - 3));
    if (!ahead) past.reverse();
    const to = past.find((d) => d.id !== not?.id && Math.abs(d.s - s) + t.gone >= wish && !(late && KIND[d.type] !== 'home' && d.type !== 'shop_with_flats'));
    for (const d of past) { if (d === to) break; if (WINDOWS.has(d.type)) t.shops.push({ door: d, by: besideRoad(e, d.s, off) }); }
    if (to) {
      if (t.gone + Math.abs(to.s - s) > most - DOOR_FAR) return null;
      for (const p of bends(e, s, to.s, off)) go(t, p, e.id);
      go(t, threshold(e, to, lane), e.id);
      go(t, to.at, e.id);
      return t.gone > most ? null : to;
    }
    if (t.gone + (ahead ? total - s : s) > most) return null;
    const id = ahead ? e.b : e.a, node = ahead ? e.pts[e.pts.length - 1] : e.pts[0], arms = armsAt(w, c, id);
    if (!arms || arms.length < 2) return null;
    const n = arms.length, mine = arms.findIndex((a) => a.e === e);
    // seen from the junction, whether they are on the side of their road towards the next one round (+1) or the one before
    const round = (side > 0) === !ahead ? 1 : -1, arm = (k: number): Arm => arms[(mine + round * k + n * 2) % n];
    const corner = (k: number): Vec2 | null => (round > 0 ? between(w, c, node, arm(k), arm(k + 1), share) : between(w, c, node, arm(k + 1), arm(k), share));
    /** The corners passed, and the road then taken: after crossing none, one, two… */
    const choices: { corners: Vec2[]; arm: Arm; weight: number }[] = [], corners: Vec2[] = [];
    for (let k = 0; k < n - 1; k++) {
      const at = corner(k), next = arm(k + 1);
      if (!at) break;
      corners.push(at);
      if (roomBy(w, c, next.e, (round > 0) === next.out ? -1 : 1)) choices.push({ corners: [...corners], arm: next, weight: 0.12 + Math.max(0, -dot(next.dir, arm(0).dir)) });
      // may they cross it?
      const over = corner(k + 1), along = (p: Vec2): number => Math.abs((p.x - node.x) * next.dir.x + (p.y - node.y) * next.dir.y);
      if (!over || k === n - 2 || !openTo(w, c, next.e) || along(at) > CROSS_WITHIN || along(over) > CROSS_WITHIN || tramAlong(w, besideRoad(next.e, next.out ? 4 : next.total - 4, 0))) break;
    }
    const roll = rng.next() * choices.reduce((sum, x) => sum + x.weight, 0);
    let sum = 0;
    const take = choices.find((x) => (sum += x.weight) > roll);
    if (!take) return null;
    /** Where along a road one is beside a point. */
    const beside = (o: GEdge, p: Vec2): number => projectToPolyline(o.pts, p).s;
    const s1 = beside(e, take.corners[0]);
    if (ahead ? s1 < s : s1 > s) return null;
    for (const p of bends(e, s, s1, off)) go(t, p, e.id);
    take.corners.forEach((p, k) => go(t, p, k === 0 ? e.id : arm(k).e.id));
    ({ e, out: ahead } = take.arm);
    // on the side of it towards the road they came by
    side = (round > 0) === ahead ? -1 : 1;
    s = beside(e, take.corners[take.corners.length - 1]);
  }
  return null;
}

/** The way as it is walked, with the stops made on it. */
function finish(t: Trail, from: Doorstep, to: Doorstep, wall: 1 | -1, late: boolean, rng: Rng): Way {
  const at = [0], stops: Stop[] = [];
  const looks = rng.next() < WINDOW, seat = rng.next() < SITS, which = rng.next(), aside = rng.range(...BY_DOOR) * (rng.next() < 0.5 ? 1 : -1), secs = rng.next();
  // whoever sits down leaves the path for the bench, and comes back to it
  const bench = seat && !late && t.benches.length ? t.benches[Math.floor(which * t.benches.length)] : null;
  let sit = -1;
  if (bench) {
    const by = projectToPolyline(t.pts, bench.by).s, f = bench.facing, x = SEAT * (aside > 0 ? 1 : -1), place = { x: bench.at.x - f.y * x, y: bench.at.y + f.x * x };
    let i = 1, s = 0;
    while (i + 1 < t.pts.length && s + dist(t.pts[i - 1], t.pts[i]) < by) { s += dist(t.pts[i - 1], t.pts[i]); i++; }
    t.pts.splice(i, 0, { x: place.x + f.x * 0.45, y: place.y + f.y * 0.45 });
    t.on.splice(i, 0, t.on[i - 1]);
    sit = i;
    stops.push({ at: 0, secs: SITTING[0] + (SITTING[1] - SITTING[0]) * secs, facing: f, seat: place, other: { x: bench.at.x + f.y * x, y: bench.at.y - f.x * x } });
  }
  for (let i = 1; i < t.pts.length; i++) at.push(at[i - 1] + dist(t.pts[i - 1], t.pts[i]));
  const length = at[at.length - 1];
  if (bench) stops[0].at = at[sit];
  else if (looks && !late && wall < 0 && t.shops.length) {
    // only those next to the windows stop, so that nobody has to go round them by the road
    const { door, by } = t.shops[Math.floor(which * t.shops.length)], s = projectToPolyline(t.pts, { x: by.x - door.out.y * aside, y: by.y + door.out.x * aside }).s;
    if (s > 4 && s < length - 4) stops.push({ at: s, secs: LOOKS[0] + (LOOKS[1] - LOOKS[0]) * secs, facing: { x: -door.out.x, y: -door.out.y } });
  }
  return { pts: t.pts, at, on: t.on, length, from, to, wall, stops };
}

/** The way someone takes from a door, or null if they find none. */
function wayFrom(w: World, c: Cache, from: Doorstep, late: boolean, rng: Rng): Way | null {
  const e = c.edges.get(from.edge)!, wish = rng.range(NEAREST, FURTHEST), start: Beside = { e, side: from.side, ahead: rng.next() < 0.5, s: from.s };
  const left = onLeft(start), share = left ? rng.range(...INNER) : rng.range(...OUTER), t = trailFrom(from.at);
  go(t, threshold(e, from, laneOf(w, c, e, from.side, share)), e.id);
  const to = toDoor(w, c, t, start, share, wish, LONGEST, from, late, rng);
  return to && finish(t, from, to, left ? -1 : 1, late, rng);
}

/** From the end of a path at a street to a door, or null. The first point is on the pavement by the path. */
export function fromPath(w: World, c: Cache, node: number, path: GEdge, back: boolean, late: boolean, rng: Rng): { t: Trail; to: Doorstep; left: boolean } | null {
  const arms = armsAt(w, c, node), out = path.a === node;
  if (!arms || !arms.length) return null;
  const total = polylineLength(path.pts), near = pointAtChainage(path.pts, out ? Math.min(6, total) : Math.max(0, total - 6)).pt, at = out ? path.pts[0] : path.pts[path.pts.length - 1], d = { x: near.x - at.x, y: near.y - at.y };
  // the path leaves between the arm before it, as they lie round the junction, and the one after
  let i = arms.findIndex((a) => half(a.dir) > half(d) || (half(a.dir) === half(d) && cross(a.dir, d) < 0));
  if (i < 0) i = arms.length;
  const n = arms.length, arm = (k: number): Arm => arms[(((i + k) % n) + n) % n];
  /** The ways to go from there: along the roads either side, or over one of them first. `gap` is the corner, counted round from the path's own. */
  const ways: { over: Arm | null; gap: number; arm: Arm; next: boolean }[] = [{ over: null, gap: 0, arm: arm(0), next: true }, { over: null, gap: 0, arm: arm(-1), next: false }];
  if (n > 1) for (const [over, gap] of [[arm(0), 1], [arm(-1), -1]] as const) {
    if (openTo(w, c, over.e) && !tramAlong(w, besideRoad(over.e, over.out ? 4 : over.total - 4, 0))) ways.push({ over, gap, arm: arm(gap), next: true }, { over, gap, arm: arm(gap - 1), next: false });
  }
  for (let first = Math.floor(rng.next() * ways.length), k = 0; k < ways.length; k++) {
    const { over, gap, arm: o, next } = ways[(first + k) % ways.length], start: Beside = { e: o.e, ahead: o.out, side: next === o.out ? -1 : 1, s: 0 }, inner = onLeft(start) !== back;
    if (!roomBy(w, c, o.e, start.side)) continue;
    const share = inner ? rng.range(...INNER) : rng.range(...OUTER), corner = (g: number): Vec2 | null => between(w, c, at, arm(g - 1), arm(g), share);
    const p = n > 1 ? corner(gap) : besideRoad(o.e, o.out ? 0.5 : o.total - 0.5, start.side * laneOf(w, c, o.e, start.side, share)), here = over ? corner(0) : p;
    if (!p || !here || (over && [p, here].some((q) => dist(q, at) > CROSS_WITHIN * 2 || Math.abs((q.x - at.x) * over.dir.x + (q.y - at.y) * over.dir.y) > CROSS_WITHIN))) continue;
    const t = trailFrom(here);
    if (over) go(t, p, over.e.id);
    start.s = projectToPolyline(o.e.pts, p).s;
    const to = toDoor(w, c, t, start, share, rng.range(...TO_PARK), 160, null, late, rng);
    if (to) return { t, to, left: inner };
  }
  return null;
}

/** The way someone takes from a door into a park at one of its ends, along its paths, and out to a door again. */
function wayThrough(w: World, c: Cache, end: number, late: boolean, rng: Rng): Way | null {
  const legs: { e: GEdge; ahead: boolean; from: number; to: number }[] = [], most = rng.range(PARK / 2, PARK);
  let node = end, gone = 0, came: GEdge | null = null;
  for (;;) {
    if (came && node !== end && c.at.has(node) && armsAt(w, c, node)) break;
    const next: GEdge[] = c.paths.get(node)!.filter((e) => e !== came), e: GEdge | undefined = next[Math.floor(rng.next() * next.length)];
    const total = e ? polylineLength(e.pts) : 0;
    if (!e || gone + total > most) {
      // too far, or no way on: they turn back, on the other side of the path
      if (e && most - gone > 60) legs.push(e.a === node ? { e, ahead: true, from: 0, to: most - gone } : { e, ahead: false, from: total, to: total - (most - gone) });
      if (!legs.length) return null;
      legs.push(...[...legs].reverse().map((l) => ({ e: l.e, ahead: !l.ahead, from: l.to, to: l.from })));
      node = end;
      break;
    }
    const ahead: boolean = e.a === node;
    legs.push({ e, ahead, from: ahead ? 0 : total, to: ahead ? total : 0 });
    gone += total;
    came = e;
    node = ahead ? e.b : e.a;
  }
  const first = fromPath(w, c, end, legs[0].e, true, late, rng), last = fromPath(w, c, node, legs[legs.length - 1].e, false, late, rng);
  if (!first || !last || first.to.id === last.to.id) return null;
  const t: Trail = { pts: [...first.t.pts].reverse(), on: [...first.t.on].reverse(), gone: 0, shops: [], benches: [] };
  legs.forEach(({ e, ahead, from, to }, k) => {
    // at a street the path is only there beyond its pavement
    const clear = (n: number): number => Math.min(Math.abs(to - from) * 0.4, c.at.has(n) ? 0.6 + Math.max(...c.at.get(n)!.map((o) => w.reach(o))) : 0.8), way = ahead ? 1 : -1;
    const s0 = from + way * (k === 0 || from === 0 || Math.abs(from - polylineLength(e.pts)) < 1e-6 ? clear(ahead ? e.a : e.b) : 0), s1 = to - way * (to === 0 || Math.abs(to - polylineLength(e.pts)) < 1e-6 ? clear(ahead ? e.b : e.a) : 0);
    const off = -way * (e.width / 4);
    go(t, besideRoad(e, s0, off), e.id);
    for (const p of bends(e, s0, s1, off)) go(t, p, e.id);
    go(t, besideRoad(e, s1, off), e.id);
    for (const b of furnitureOf(w, e).benches) { const s = projectToPolyline(e.pts, b.at).s; if ((s - s0) * way > 3 && (s1 - s) * way > 3) t.benches.push({ at: b.at, facing: b.facing, by: besideRoad(e, s, off) }); }
  });
  go(t, last.t.pts[0], legs[legs.length - 1].e.id);
  last.t.pts.slice(1).forEach((p, i) => go(t, p, last.t.on[i]));
  return finish(t, first.to, last.to, last.left ? -1 : 1, late, rng);
}

/** Those who may set out from one place in a spell, `most` an hour at its busiest. */
function settingOut(w: World, c: Cache, name: string, from: Doorstep | number, most: number, spell: number): Setting[] {
  const key = `${name}:${spell}`;
  let out = c.spells.get(key);
  if (out) return out;
  out = [];
  const rng = makeRng(deriveSeed(w.city.seed, `out:${key}`));
  for (let left = (most * SPELL) / 3600, k = 0; rng.next() < left; left--, k++) out.push({ id: `${key}:${k}`, start: (spell + rng.next()) * SPELL, from, if: rng.next() });
  c.spells.set(key, out);
  return out;
}

function walkerOf(w: World, c: Cache, x: Setting, late: boolean): Walker | null {
  const id = late ? `${x.id}:late` : x.id;
  let p = c.ways.get(id);
  if (p === undefined) {
    const seed = deriveSeed(w.city.seed, `walker:${id}`), rng = makeRng(seed), way = typeof x.from === 'number' ? wayThrough(w, c, x.from, late, rng) : wayFrom(w, c, x.from, late, rng);
    p = way && { id, seed, start: x.start, pace: rng.range(SLOW, FAST), way };
    c.ways.set(id, p);
  }
  return p;
}

/** How long someone is out for (s). */
export const lasts = (p: Walker): number => p.way.length / p.pace + p.way.stops.reduce((sum, x) => sum + x.secs, 0);
/** How far along their way someone is at a time, and where they have stopped, for how long, and for how long yet (s). */
export function progress(p: Walker, t: number): { s: number; stop: Stop | null; since: number; left: number } {
  let gone = t - p.start;
  for (const x of p.way.stops) {
    if (gone * p.pace <= x.at) break;
    const since = gone - x.at / p.pace;
    if (since < x.secs) return { s: x.at, stop: x, since, left: x.secs - since };
    gone -= x.secs;
  }
  return { s: gone * p.pace, stop: null, since: 0, left: 0 };
}

/** What was worked out for more spells or people than this is let go. */
const KEEP = 20_000;
/** Everyone out at a time who may be within `r` of a point, in the order of their ids. */
export function walkersNear(w: World, at: Vec2, r: number, { t, minute, runs }: Now): Walker[] {
  const c = cacheOf(w), far = r + LONGEST, out: Walker[] = [], now = Math.floor(t / SPELL);
  if (c.spells.size > KEEP) c.spells.clear();
  if (c.ways.size > KEEP) c.ways.clear();
  const look = (x: Setting, kind: keyof typeof DAYS): void => {
    // it was as busy as it was when they set out
    const then = runs ? minute - (t - x.start) / 60 : minute, day = ((then % 1440) + 1440) % 1440;
    if (x.start > t || x.if >= busy(kind, day)) return;
    const p = walkerOf(w, c, x, day < OPEN[0] || day >= OPEN[1]);
    if (p && t - x.start < lasts(p)) out.push(p);
  };
  for (const spell of c.roads.keys()) if (spell < now - 1 || spell > now) c.roads.delete(spell);
  const roads = w.roads.query(around(at, far));
  for (const spell of [now - 1, now]) {
    let of = c.roads.get(spell);
    if (!of) c.roads.set(spell, (of = new Map()));
    for (const e of roads) {
      if (e.streetId === undefined || !inBox(e.pts, at, far)) continue;
      let all = of.get(e.id);
      if (!all) {
        const more = c.busier.get(e.streetId) ?? 1;
        of.set(e.id, (all = doorstepsOf(w, e).flatMap((d) => settingOut(w, c, d.id, d, (LEAVE[d.type] ?? LEAVE_OTHER) * more, spell)).sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1))));
      }
      for (const x of all) {
        if (x.start > t) break;
        const d = x.from as Doorstep;
        if (t - x.start < LASTS && dist(d.at, at) <= far) look(x, KIND[d.type] ?? 'office');
      }
    }
  }
  const by = r + 160;
  for (const { ends, box } of c.parks) {
    if (at.x < box.minX - by || at.x > box.maxX + by || at.y < box.minY - by || at.y > box.maxY + by) continue;
    for (const n of ends) for (let spell = now - SPELLS_BACK; spell <= now; spell++) for (const x of settingOut(w, c, `park:${n}`, n, STROLLS, spell)) look(x, 'park');
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Where someone is `s` metres along their way: the point, which way they face, and the road they are beside. */
export function along(way: Way, s: number): { at: Vec2; dir: Vec2; on: number } {
  let i = 1;
  while (i + 1 < way.pts.length && way.at[i] < s) i++;
  const long = way.at[i] - way.at[i - 1] || 1, a = way.pts[i - 1], b = way.pts[i];
  return { at: lerp(a, b, Math.max(0, Math.min(1, (s - way.at[i - 1]) / long))), dir: { x: (b.x - a.x) / long, y: (b.y - a.y) / long }, on: way.on[i - 1] };
}
