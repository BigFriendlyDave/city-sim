// The people in the streets: who comes out of which door when, and the way each takes along the pavements to another. It
// follows from the city and the time alone. They keep to one side of the street, as buildings are on their left or their
// right all the way: at a corner they turn with it, or cross the mouth of the street there and go on.
import { bbox, dist, dot, cross, lerp, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import type { City, GEdge, Plot } from '../model/types';
import { tramAlong } from './furniture';
import type { World } from './greenery';
import { frontNormal } from './looks';

/** A door that people use, and where along which side of its road it is (+ is where the road's own offsets are +); `climb` is what its steps rise, over `run` (m). */
export interface Doorstep { id: string; type: Plot['type']; at: Vec2; out: Vec2; edge: number; s: number; side: 1 | -1; climb: number; run: number }
/** The way someone takes: `at` is how far along each point is (m), `on` the road by which each piece of it lies, and `wall` whether the buildings are on their right (1) or left (-1). */
export interface Way { pts: Vec2[]; at: number[]; on: number[]; length: number; from: Doorstep; to: Doorstep; wall: 1 | -1 }
/** Someone walking: from when (s), how fast (m/s). `seed` is for how they look. */
export interface Walker { id: string; seed: number; start: number; pace: number; way: Way }

/** The times that people set out are drawn up for so many seconds at once. */
const SPELL = 300;
/** They walk between these, and no way is longer than the last (m). */
const NEAREST = 40, FURTHEST = 150, LONGEST = 210;
const SLOW = 1.05, FAST = 1.6;
/** Nobody walks for longer than this (s). */
const LASTS = LONGEST / SLOW;
/** How far across the pavement from the kerb they go: next to the buildings if those are on their left, or else further out. */
const INNER = [0.76, 0.84] as const, OUTER = [0.51, 0.56] as const;
/** They keep so far from walls, some of which stand forward over the pavement, but no nearer to the kerb than the lamps and bins let them (m). */
const WALL = 0.32, FROM_KERB = 0.85, SHOULDER = 0.22;
/** A door is no further from its road than this, and no higher over the ground without steps (m). */
const DOOR_FAR = 25, DOOR_STEP = 0.2;
/** A street is crossed no further than this from the junction, as cars stand beyond (m), and a corner is no further off. */
const CROSS_WITHIN = 7, CORNER_FAR = 20;
/** Two roads that go on nearly straight have no corner between them. */
const STRAIGHT = 0.3;

/** How many people come out of a door in an hour. */
const LEAVE: Partial<Record<Plot['type'], number>> = {
  shop: 40, shop_with_flats: 34, shopping_centre: 120, office: 30, tenement: 20, tower: 40, terrace: 6, semi: 6, detached: 5, villa: 5,
};
const LEAVE_OTHER = 12;

/** A road as it leaves a junction; `out` is whether it starts there. */
interface Arm { e: GEdge; out: boolean; dir: Vec2; total: number }
interface Cache {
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
  ways: Map<string, Walker | null>;
}
/** Someone who is to set out. */
interface Setting { id: string; start: number; door: Doorstep }

const caches = new WeakMap<City, Cache>();
function cacheOf(w: World): Cache {
  let c = caches.get(w.city);
  if (!c || c.transit !== w.city.transit) {
    const at = new Map<number, GEdge[]>();
    for (const e of w.city.roads.edges) if (e.cls !== 'footpath') for (const n of e.a === e.b ? [e.a, e.a] : [e.a, e.b]) { const l = at.get(n); if (l) l.push(e); else at.set(n, [e]); }
    c = { transit: w.city.transit, arms: new Map(), at, edges: new Map(w.city.roads.edges.map((e) => [e.id, e])), steps: new Map(), open: new Map(), walls: new Map(), spells: new Map(), ways: new Map() };
    caches.set(w.city, c);
  }
  return c;
}

const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const pavementOf = (w: World, e: GEdge): number => w.reach(e) - e.width / 2;
const crossing = (a: Vec2[], b: Vec2[]): boolean => a.some((p, i) => i > 0 && b.some((q, k) => k > 0 && segIntersect(a[i - 1], p, b[k - 1], q) !== null));

/** Whether people walk along a road: it has pavements, and no railway crosses it on the level. */
function openTo(w: World, c: Cache, e: GEdge): boolean {
  let o = c.open.get(e.id);
  if (o === undefined) {
    o = pavementOf(w, e) > 0 && e.a !== e.b && (e.bridge || [...w.rail.query(bbox(e.pts))].every((r) => r.tunnel || r.bridge || !crossing(e.pts, r.pts)));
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
function laneOf(w: World, c: Cache, e: GEdge, side: 1 | -1, share: number): number {
  const kerb = e.width / 2, wish = pavementOf(w, e) * share;
  return kerb + Math.min(wish, Math.max(Math.min(FROM_KERB, wish), wallOf(w, c, e, side) - WALL - kerb));
}
/** Whether there is room to walk along one side of a road: here and there a wall takes up its pavement. */
const roomBy = (w: World, c: Cache, e: GEdge, side: 1 | -1): boolean => openTo(w, c, e) && wallOf(w, c, e, side) - laneOf(w, c, e, side, OUTER[0]) >= SHOULDER;

/** Which half of the turn from +x a direction is in, for putting directions in order round a point. */
const half = (d: Vec2): number => (d.y > 0 || (d.y === 0 && d.x > 0) ? 0 : 1);
function armsAt(w: World, c: Cache, node: number): Arm[] | null {
  let l = c.arms.get(node);
  if (l !== undefined) return l;
  l = (c.at.get(node) ?? []).map((e): Arm => {
    const total = polylineLength(e.pts), out = e.a === node, from = out ? e.pts[0] : e.pts[e.pts.length - 1], near = Math.min(6, total);
    const p = pointAtChainage(e.pts, out ? near : total - near).pt, d = dist(from, p) || 1;
    return { e, out, dir: { x: (p.x - from.x) / d, y: (p.y - from.y) / d }, total };
  }).sort((a, b) => half(a.dir) - half(b.dir) || -cross(a.dir, b.dir) || a.e.id - b.e.id);
  if (l.length < 2 || l.some((a) => a.e.cls === 'motorway' || a.e.a === a.e.b)) l = null;
  c.arms.set(node, l);
  return l;
}

/** The corner between the road `a` and the next one round, so far from the middle of each; null if there is none to stand at. */
function cornerOf(node: Vec2, a: Arm, b: Arm, ha: number, hb: number): Vec2 | null {
  const k = cross(a.dir, b.dir);
  if (Math.abs(k) < STRAIGHT) {
    if (dot(a.dir, b.dir) > 0) return null;
    const h = Math.max(ha, hb), n = { x: -a.dir.y + b.dir.y, y: a.dir.x - b.dir.x }, l = Math.sqrt(n.x * n.x + n.y * n.y);
    return { x: node.x + (n.x / l) * h, y: node.y + (n.y / l) * h };
  }
  const p = { x: node.x + (a.dir.x * hb + b.dir.x * ha) / k, y: node.y + (a.dir.y * hb + b.dir.y * ha) / k };
  return dist(p, node) > CORNER_FAR ? null : p;
}

/** The point beside a road, `off` from its middle: + is on the right of whoever goes along it, as y points south. */
function besideRoad(e: GEdge, s: number, off: number): Vec2 {
  const { pt, dir } = pointAtChainage(e.pts, s);
  return { x: pt.x - dir.y * off, y: pt.y + dir.x * off };
}
/** The points beside a road's own bends between two places along it, in the order they are passed. */
function bends(e: GEdge, s0: number, s1: number, off: number): Vec2[] {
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

/** The way someone takes from a door, or null if they find none. */
function wayFrom(w: World, c: Cache, from: Doorstep, rng: Rng): Way | null {
  const first = c.edges.get(from.edge)!, wish = rng.range(NEAREST, FURTHEST);
  let e = first, side = from.side, ahead = rng.next() < 0.5, s = from.s;
  // the side that is + of a road is on the right of whoever goes along it, as y points south
  const left = (side < 0) === ahead, share = left ? rng.range(...INNER) : rng.range(...OUTER);
  const lane = (o: GEdge, on: 1 | -1): number => laneOf(w, c, o, on, share);
  /** The corner from an arm to the next one round. */
  const between = (node: Vec2, a: Arm, b: Arm): Vec2 | null => cornerOf(node, a, b, lane(a.e, a.out ? 1 : -1), lane(b.e, b.out ? -1 : 1));
  const pts = [from.at, threshold(first, from, lane(first, side))], on = [first.id];
  let gone = 0;
  const go = (p: Vec2, edge: number): void => { gone += dist(pts[pts.length - 1], p); pts.push(p); on.push(edge); };
  for (let turns = 0; turns < 8; turns++) {
    const total = polylineLength(e.pts), off = side * lane(e, side);
    const doors = doorstepsOf(w, e).filter((d) => d.side === side && d.id !== from.id && (ahead ? d.s - s : s - d.s) + gone >= wish && (ahead ? d.s > s + 3 : d.s < s - 3));
    const to = ahead ? doors[0] : doors[doors.length - 1];
    if (to) {
      if (gone + Math.abs(to.s - s) > LONGEST - DOOR_FAR) return null;
      for (const p of bends(e, s, to.s, off)) go(p, e.id);
      go(threshold(e, to, lane(e, side)), e.id);
      go(to.at, e.id);
      const at = [0];
      for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + dist(pts[i - 1], pts[i]));
      return at[at.length - 1] > LONGEST ? null : { pts, at, on, length: at[at.length - 1], from, to, wall: left ? -1 : 1 };
    }
    if (gone + (ahead ? total - s : s) > LONGEST) return null;
    const id = ahead ? e.b : e.a, node = ahead ? e.pts[e.pts.length - 1] : e.pts[0], arms = armsAt(w, c, id);
    if (!arms) return null;
    const n = arms.length, mine = arms.findIndex((a) => a.e === e);
    // seen from the junction, whether they are on the side of their road towards the next one round (+1) or the one before
    const round = (side > 0) === !ahead ? 1 : -1, arm = (k: number): Arm => arms[(mine + round * k + n * 2) % n];
    const corner = (k: number): Vec2 | null => (round > 0 ? between(node, arm(k), arm(k + 1)) : between(node, arm(k + 1), arm(k)));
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
    for (const p of bends(e, s, s1, off)) go(p, e.id);
    take.corners.forEach((p, k) => go(p, k === 0 ? e.id : arm(k).e.id));
    ({ e, out: ahead } = take.arm);
    // on the side of it towards the road they came by
    side = (round > 0) === ahead ? -1 : 1;
    s = beside(e, take.corners[take.corners.length - 1]);
  }
  return null;
}

/** Those who set out from the doors along a road in a spell. */
function settingOut(w: World, c: Cache, e: GEdge, spell: number): Setting[] {
  const key = `${e.id}:${spell}`;
  let out = c.spells.get(key);
  if (out) return out;
  out = [];
  for (const door of doorstepsOf(w, e)) {
    const rng = makeRng(deriveSeed(w.city.seed, `out:${door.id}:${spell}`));
    for (let left = ((LEAVE[door.type] ?? LEAVE_OTHER) * SPELL) / 3600, k = 0; rng.next() < left; left--, k++) out.push({ id: `${door.id}:${spell}:${k}`, start: (spell + rng.next()) * SPELL, door });
  }
  c.spells.set(key, out);
  return out;
}

function walkerOf(w: World, c: Cache, x: Setting): Walker | null {
  let p = c.ways.get(x.id);
  if (p === undefined) {
    const seed = deriveSeed(w.city.seed, `walker:${x.id}`), rng = makeRng(seed), way = wayFrom(w, c, x.door, rng);
    p = way && { id: x.id, seed, start: x.start, pace: rng.range(SLOW, FAST), way };
    c.ways.set(x.id, p);
  }
  return p;
}

/** What was worked out for more spells or people than this is let go. */
const KEEP = 20_000;
/** Everyone out walking at a time (s) who may be within `r` of a point, in the order of their ids. */
export function walkersNear(w: World, at: Vec2, r: number, t: number): Walker[] {
  const c = cacheOf(w), far = r + LONGEST, out: Walker[] = [], now = Math.floor(t / SPELL);
  if (c.spells.size > KEEP) c.spells.clear();
  if (c.ways.size > KEEP) c.ways.clear();
  for (const e of w.roads.query(around(at, far))) {
    if (e.streetId === undefined || projectToPolyline(e.pts, at).dist > far) continue;
    for (const spell of [now - 1, now]) for (const x of settingOut(w, c, e, spell)) {
      if (x.start > t || t - x.start > LASTS || dist(x.door.at, at) > far) continue;
      const p = walkerOf(w, c, x);
      if (p && t - x.start < p.way.length / p.pace) out.push(p);
    }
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
