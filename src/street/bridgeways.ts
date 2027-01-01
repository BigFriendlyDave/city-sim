// The ways over the footbridges: for passengers between two platforms, and for the viewer, who comes up from the path or street
// that leads to the station, and can go along its platforms.
import { dist, lerp, polylineLength, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, GEdge, RailNode } from '../model/types';
import { SLOPE_OFF, accessesOf, onto } from './access';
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

/** The viewer goes along a platform this far from the line, and keeps so far to one side of the rail in the middle of the stairs (m). */
const LANE = 4.85, ASIDE = 0.55;
/** What is laid for the viewer is numbered from here on, so many to a station. */
const FIRST = 1_000_000_000, EACH = 16;

/** The ways at a station with a footbridge, or an island: from the path or the street to its platforms, along them, and over the bridge. None if nothing leads to it. */
export function stationWays(city: City, n: RailNode): GEdge[] {
  const w = worldOf(city), b = footbridgeOf(w, n), all = platformsOf(w, n.id), island = all.length === 2 && !!all[0].island;
  if (!b && !island) return [];
  const access = accessesOf(w, cacheOf(w)).accessOf(n).map((l) => l.find((a) => a.over === undefined));
  if (!access.some((a) => a)) return [];
  const out: GEdge[] = [], name = n.station!.name, spots = new Map<string, number>();
  const spot = (key: string): number => { let id = spots.get(key); if (id === undefined) { id = -1 - (n.id * EACH + spots.size); spots.set(key, id); } return id; };
  const lay = (from: string, to: string, way: Tread[], meets?: GEdge['meets']): void => {
    const l = way.filter((q, i) => i === 0 || dist(q.at, way[i - 1].at) > 0.01);
    if (l.length > 1) out.push({ id: FIRST + n.id * EACH + out.length, a: spot(from), b: spot(to), pts: l.map((q) => q.at), cls: 'footpath', width: 3, bridge: false, within: { name, level: l.map((q) => q.z) }, ...(meets ? { meets } : {}) });
  };
  /** Where the way comes to a platform from the path or the street. */
  const startOf = (a: Access): { meets: GEdge['meets']; from: Vec2 } | null => {
    const last = a.legs[a.legs.length - 1];
    return last ? { meets: { edge: last.e.id, s: last.to }, from: besideRoad(last.e, last.to, 0) }
      : 'edge' in a.street ? { meets: { edge: a.street.edge.id, s: a.street.s }, from: besideRoad(a.street.edge, a.street.s, a.street.side * w.reach(a.street.edge)) } : null;
  };
  const overGrass = (from: Vec2, a: Access): Tread[] => [from, ...a.grass].flatMap((p, i, l) => (i ? grass(w, l[i - 1], p).slice(i > 1 ? 1 : 0) : []));
  if (!b) {
    // up the slope, and round the platform: along one side of it and back along the other
    const k = access[0] ? 0 : 1, a = access[k]!, start = startOf(a), long = polylineLength(all[0].pts), mid = (s: number): Tread => { const { at, z } = onto(all[0], s, PLATFORM.far); return { at, z }; };
    if (!start) return [];
    const { at, z } = onto(all[k], 0, SLOPE_OFF);
    lay('in', 'near', [...overGrass(start.from, a), { at, z }, mid(2.5)], start.meets);
    for (const f of all) lay('near', 'far', [mid(2.5), ...along(f, 5, long - 4, LANE), mid(long - 2)]);
    return out;
  }
  const over = crossing(b, flightTo(b, all[0]), flightTo(b, all[1]), ASIDE), feet = [over[0], over[over.length - 1]];
  all.forEach((f, k) => {
    const t = flightTo(b, f), long = polylineLength(f.pts), ends = [onto(f, 2.5, LANE), onto(f, long - 2.5, LANE)], tops = [0, long].map((s) => onto(f, s, SLOPE_OFF));
    if (t.ground) {
      const e = nearer(f, feet[k].at);
      lay(`${k}0`, `${k}1`, along(f, 2.5, long - 2.5, LANE));
      lay(`foot${k}`, `${k}${e}`, [...grass(w, feet[k].at, before(f, e)), tops[e], ends[e]]);
    } else {
      const s = joinAt(b, f, t), turn = onto(f, s, LANE);
      lay(`${k}0`, `turn${k}`, along(f, 2.5, s, LANE));
      lay(`turn${k}`, `${k}1`, along(f, s, long - 2.5, LANE));
      lay(`turn${k}`, `foot${k}`, [turn, feet[k]]);
    }
    const a = access[k];
    if (!a) return;
    const start = startOf(a);
    if (!start) return;
    lay(`in${k}`, `${k}${a.end}`, [...overGrass(start.from, a), tops[a.end], ends[a.end]], start.meets);
  });
  lay('foot0', 'foot1', over);
  return out;
}
