// The ways over the footbridges: for passengers between two platforms, and for the viewer, who comes up from the path or street
// that leads to the station, and can go along its platforms.
import { dist, lerp, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, GEdge, RailNode } from '../model/types';
import { SHORT, SLOPE_OFF, accessesOf, onto } from './access';
import type { Access } from './access';
import { bridgePoint, footbridgeOf } from './footbridges';
import type { World } from './greenery';
import { PLATFORM, SLOPE, platformsOf } from './platforms';
import { worldOf } from './scene';
import type { SceneFlight, SceneFootbridge, ScenePlatform } from './types';
import { besideRoad, cacheOf } from './walkers';

/** A point on the way, and the height of the floor there. */
export interface Tread { at: Vec2; z: number }

/** The stair of a bridge that leads to a platform. */
function flightTo(b: SceneFootbridge, f: ScenePlatform): SceneFlight {
  const p = f.pts[0], q = f.pts[f.pts.length - 1], side = ((q.x - p.x) * b.along.x + (q.y - p.y) * b.along.y > 0 ? f.side : -f.side);
  return b.flights.find((t) => t.side === side)!;
}
/** Where one turns from a platform to the foot of its stair, along the platform. */
const joinAt = (b: SceneFootbridge, f: ScenePlatform, t: SceneFlight): number => projectToPolyline(f.pts, bridgePoint(b, t.dir * (b.half + t.till - t.turn / 2), t.side * t.y0)).s;
/** What people keep free of a platform, for those who come from the stair: from where to where along it. */
export function turnOf(b: SceneFootbridge, f: ScenePlatform): [number, number][] {
  const t = flightTo(b, f);
  if (t.ground) return [];
  const s = joinAt(b, f, t);
  return [[s - t.turn / 2, s + t.turn / 2]];
}

/** Up one stair, across and down the other, `off` to the left of the middle; from the foot of the first to the foot of the second. */
export function crossing(b: SceneFootbridge, up: SceneFlight, down: SceneFlight, off: number): Tread[] {
  const out: Tread[] = [], at = (x: number, y: number, z: number): void => { out.push({ at: bridgePoint(b, x, y), z }); };
  const stair = (t: SceneFlight, y: number): [number, number, number][] => {
    const top = (t.steps - t.rest) * t.tread, half = t.foot + t.rest * t.rise, end = t.ground ? t.till - 0.4 : t.till - t.turn / 2;
    return ([[0, b.deck], [top, half], [top + t.landing, half], [t.run, t.foot], [end, t.foot]] as const).map(([x, z]) => [t.dir * (b.half + x), y, z]);
  };
  const mid = (t: SceneFlight): number => (t.side * (t.y0 + t.y1)) / 2, ya = mid(up) + up.dir * off, yb = mid(down) - down.dir * off, x = -up.side * off;
  for (const q of stair(up, ya).reverse()) at(...q);
  at(x, ya, b.deck); at(x, yb, b.deck);
  for (const q of stair(down, yb)) at(...q);
  return out;
}

/** Along a platform, from one place to another. */
function along(f: ScenePlatform, from: number, to: number, off: number): Tread[] {
  const n = Math.max(1, Math.ceil(Math.abs(to - from) / 5));
  return Array.from({ length: n + 1 }, (_, i) => { const { at, z } = onto(f, from + ((to - from) * i) / n, off); return { at, z }; });
}
/** Over the grass. */
function grass(w: World, from: Vec2, to: Vec2): Tread[] {
  const n = Math.max(1, Math.ceil(dist(from, to) / 3));
  return Array.from({ length: n + 1 }, (_, i) => { const at = lerp(from, to, i / n); return { at, z: w.surface(at) }; });
}
/** The ground before the slope at one end of a platform. */
function before(f: ScenePlatform, end: 0 | 1): Vec2 {
  const { at, dir } = onto(f, end ? polylineLength(f.pts) : 0, SLOPE_OFF), out = (end ? 1 : -1) * (SLOPE + 0.3);
  return { x: at.x + dir.x * out, y: at.y + dir.y * out };
}
/** The end of a platform that is the nearer to the foot of a stair on the ground. */
const nearer = (f: ScenePlatform, p: Vec2): 0 | 1 => (dist(before(f, 1), p) < dist(before(f, 0), p) ? 1 : 0);

/** From an end of one platform (from the ground before its slope) over the bridge to the other; and how far along that one is then. */
export function overBridge(w: World, b: SceneFootbridge, f: ScenePlatform, to: ScenePlatform, end: 0 | 1, lane: number, off: number): { way: Tread[]; s: number } {
  const up = flightTo(b, f), down = flightTo(b, to), over = crossing(b, up, down, off), way: Tread[] = [], top = (g: ScenePlatform, e: 0 | 1): number => (e ? polylineLength(g.pts) : 0);
  const slope = (g: ScenePlatform, e: 0 | 1): Tread => { const { at, z } = onto(g, top(g, e), SLOPE_OFF); return { at, z }; }, last = over[over.length - 1].at;
  if (!up.ground) way.push(slope(f, end), ...along(f, top(f, end) + (end ? -2.5 : 2.5), joinAt(b, f, up), lane));
  else {
    const e = nearer(f, over[0].at);
    if (e !== end) way.push(slope(f, end), ...along(f, top(f, end) + (end ? -2.5 : 2.5), top(f, e) + (e ? -2.5 : 2.5), lane), slope(f, e));
    way.push(...grass(w, before(f, e), over[0].at).slice(0, -1));
  }
  way.push(...over);
  if (!down.ground) return { way, s: joinAt(b, to, down) };
  const e = nearer(to, last);
  way.push(...grass(w, last, before(to, e)).slice(1), slope(to, e));
  return { way, s: top(to, e) + (e ? -2.5 : 2.5) };
}

/** No way at a station goes further from its middle than this (m). */
export const STATION = 160;
/** The viewer goes along a platform this far from the line, and keeps so far to one side of the rail in the middle of the stairs (m). */
const LANE = 4.85, ASIDE = 0.55;
/** What is laid for the viewer is numbered from here on, so many to a station. */
const FIRST = 1_000_000_000, EACH = 32;

/** What people keep free of the line where a path ends with no way on to a platform, and how far back it may be cut for that (m). */
const TRACKSIDE = 6, CUT = 40;
/** A path is drawn so far on past the place where people leave it, and goes so far up to a platform's slope (m). */
const ON = 1, UP_TO = 0.4;

/**
 * At a station on the ground: the `ways` of the viewer from the paths and the street to its platforms, along them, and over the
 * footbridge; what there is of them on the `ground`, to be drawn as paths; and how much is left of the paths that lead to the middle of the
 * station, by road: they end where one leaves them for a platform, not on the rails. Only where one comes from either side, and there is no
 * footbridge, do they go over the line.
 */
export interface StationWays { ways: GEdge[]; ground: GEdge[]; left: Map<number, [number, number]> }
const caches = new WeakMap<City, Map<number, StationWays>>();
export function waysAt(city: City, n: RailNode): StationWays {
  let c = caches.get(city);
  if (!c) { c = new Map(); caches.set(city, c); }
  let l = c.get(n.id);
  if (!l) { l = build(city, n); c.set(n.id, l); }
  return l;
}
export const stationWays = (city: City, n: RailNode): GEdge[] => waysAt(city, n).ways;

function build(city: City, n: RailNode): StationWays {
  const ways: GEdge[] = [], ground: GEdge[] = [], left: StationWays['left'] = new Map(), none = { ways, ground, left };
  if (!n.station || n.station.underground || n.hall || n.down) return none;
  const w = worldOf(city), b = footbridgeOf(w, n), all = platformsOf(w, n.id), { accessOf, onFrom } = accessesOf(w, cacheOf(w));
  const paths = [...w.roads.query({ minX: n.x - SHORT, maxX: n.x + SHORT, minY: n.y - SHORT, maxY: n.y + SHORT })]
    .filter((e) => e.cls === 'footpath' && !e.within && !e.bridge && e.to === undefined && e.a !== e.b && Math.min(dist(e.pts[0], n), dist(e.pts[e.pts.length - 1], n)) < SHORT).sort((p, q) => p.id - q.id);
  // every way to a platform; and on from each path that is not on one
  const access: { k: number; a: Access }[] = [], ending = (a: Access): number => a.legs[a.legs.length - 1]?.e.id ?? -1;
  const add = (k: number, a: Access): void => {
    const last = a.legs[a.legs.length - 1];
    if (!access.some((o) => { const l = o.a.legs[o.a.legs.length - 1]; return o.k === k && o.a.end === a.end && ending(o.a) === ending(a) && l?.to === last?.to; })) access.push({ k, a });
  };
  accessOf(n).forEach((l, k) => { for (const a of l) if (a.over === undefined) add(k, a); });
  for (const e of paths) if (!access.some(({ a }) => ending(a) === e.id)) { const on = onFrom(n, e); if (on) add(on.k, on.a); }

  const rails = city.rail.edges.filter((e) => !e.tunnel && (e.a === n.id || e.b === n.id));
  const sides = new Set(paths.map((e) => {
    const long = polylineLength(e.pts), p = pointAtChainage(e.pts, dist(e.pts[0], n) < SHORT ? Math.min(long, 16) : Math.max(0, long - 16)).pt;
    return rails.map((r) => ({ r, q: projectToPolyline(r.pts, p) })).sort((x, y) => x.q.dist - y.q.dist || x.r.id - y.r.id).map(({ r, q }) => (r.a === n.id ? q.side : -q.side) * (r === rails[0] || r.a !== rails[0].a && r.b !== rails[0].b ? 1 : -1))[0];
  }));
  // or one comes to one platform, and another to the one across the line
  const only = new Set(paths.map((e) => [...new Set(access.filter(({ a }) => ending(a) === e.id).map(({ k }) => k))]).filter((l) => l.length === 1).map(([k]) => k));
  if (b || all[0]?.island || (sides.size < 2 && only.size < 2)) for (const e of paths) {
    const long = polylineLength(e.pts), back = dist(e.pts[0], n) < SHORT, from = (s: number): number => (back ? s : long - s);
    const gone = access.filter(({ a }) => ending(a) === e.id).map(({ a }) => from(a.legs[a.legs.length - 1].to));
    let cut = gone.length ? Math.max(0, Math.min(...gone) - ON) : -1;
    if (cut < 0) for (let s = 0; s <= Math.min(CUT, long) && cut < 0; s += 0.5) { const p = pointAtChainage(e.pts, from(s)).pt; if (rails.every((r) => projectToPolyline(r.pts, p).dist > TRACKSIDE)) cut = s; }
    if (cut > 0) left.set(e.id, back ? [cut, long] : [0, long - cut]);
  }
  if (!access.length) return none;

  const name = n.station.name, spots = new Map<string, number>();
  const spot = (key: string): number => { let id = spots.get(key); if (id === undefined) { id = -1 - (n.id * EACH + spots.size); spots.set(key, id); } return id; };
  const lay = (from: string, to: string, way: Tread[], meets?: GEdge['meets']): void => {
    const l = way.filter((q, i) => i === 0 || dist(q.at, way[i - 1].at) > 0.01);
    if (l.length > 1) ways.push({ id: FIRST + n.id * EACH + ways.length, a: spot(from), b: spot(to), pts: l.map((q) => q.at), cls: 'footpath', width: 3, bridge: false, within: { name, level: l.map((q) => q.z) }, ...(meets ? { meets } : {}) });
  };
  /** A path on the ground, to the foot of a platform's slope, whose top is at `up`. */
  const draw = (pts: Vec2[], up: Vec2): void => {
    const end = pts[pts.length - 1], on = [...pts.slice(0, -1), lerp(end, up, Math.min(1, UP_TO / (dist(end, up) || 1)))].filter((p, i, l) => i === 0 || dist(p, l[i - 1]) > 0.05);
    if (on.length > 1) ground.push({ id: -1 - ground.length, a: -1, b: -1, pts: on, cls: 'footpath', width: 2, bridge: false });
  };
  /** Where the way comes to a platform from the path or the street. */
  const startOf = (a: Access): { meets: GEdge['meets']; from: Vec2 } | null => {
    const last = a.legs[a.legs.length - 1];
    return last ? { meets: { edge: last.e.id, s: last.to }, from: besideRoad(last.e, last.to, 0) }
      : 'edge' in a.street ? { meets: { edge: a.street.edge.id, s: a.street.s }, from: besideRoad(a.street.edge, a.street.s, a.street.side * w.reach(a.street.edge)) } : null;
  };
  const overGrass = (from: Vec2, a: Access): Tread[] => [from, ...a.grass].flatMap((p, i, l) => (i ? grass(w, l[i - 1], p).slice(i > 1 ? 1 : 0) : []));
  const island = !b && all.length === 2 && !!all[0].island;
  if (island) {
    // up the slope, and round the platform: along one side of it and back along the other
    const long = polylineLength(all[0].pts), mid = (s: number): Tread => { const { at, z } = onto(all[0], s, PLATFORM.far); return { at, z }; }, seen = new Set<string>();
    for (const { k, a } of access) {
      const start = startOf(a), last = a.legs[a.legs.length - 1], key = `${ending(a)}`;
      // to either side of it they come by the same way
      if (!start || seen.has(key)) continue;
      seen.add(key);
      const { at, z } = onto(all[k], 0, SLOPE_OFF);
      lay(last ? `in${key}` : 'in', 'near', [...overGrass(start.from, a), { at, z }, mid(2.5)], start.meets);
      draw([start.from, ...a.grass], at);
    }
    for (const f of all) lay('near', 'far', [mid(2.5), ...along(f, 5, long - 4, LANE), mid(long - 2)]);
    return none;
  }
  const over = b && crossing(b, flightTo(b, all[0]), flightTo(b, all[1]), ASIDE), feet = over && [over[0], over[over.length - 1]];
  all.forEach((f, k) => {
    const long = polylineLength(f.pts), ends = [onto(f, 2.5, LANE), onto(f, long - 2.5, LANE)], tops = [0, long].map((s) => onto(f, s, SLOPE_OFF)), t = b && flightTo(b, f), own = access.filter((o) => o.k === k);
    if (!b || !feet || !t || t.ground) {
      if (b || own.length) lay(`${k}0`, `${k}1`, along(f, 2.5, long - 2.5, LANE));
      if (feet) {
        const e = nearer(f, feet[k].at), foot = before(f, e);
        lay(`foot${k}`, `${k}${e}`, [...grass(w, feet[k].at, foot), tops[e], ends[e]]);
        draw([feet[k].at, foot], tops[e].at);
      }
    } else {
      const s = joinAt(b, f, t), turn = onto(f, s, LANE);
      lay(`${k}0`, `turn${k}`, along(f, 2.5, s, LANE));
      lay(`turn${k}`, `${k}1`, along(f, s, long - 2.5, LANE));
      lay(`turn${k}`, `foot${k}`, [turn, feet[k]]);
    }
    own.forEach(({ a }, i) => {
      const start = startOf(a);
      if (!start) return;
      lay(`in${k}${i ? `-${i}` : ''}`, `${k}${a.end}`, [...overGrass(start.from, a), tops[a.end], ends[a.end]], start.meets);
      draw([start.from, ...a.grass], tops[a.end].at);
    });
  });
  if (over) lay('foot0', 'foot1', over);
  return none;
}
