// The ways on foot to the platforms of a station: from the street by the path to it and over the grass to the end of a platform,
// down the stair to one below the street, or from the other platform over the footbridge.
import { bbox, dist, lerp, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { GEdge, RailNode, Stair } from '../model/types';
import { footbridgeOf, inStair } from './footbridges';
import type { World } from './greenery';
import { frontAt, hallPoint, yardOf } from './hall';
import { SPREAD, beforeTrack, islandsAt, wideBy } from './islands';
import { nearLine, shapesBy } from './near';
import { PLATFORM, SLOPE, beyond, onPlatform, platformsOf } from './platforms';
import { STAIR, stairPoint } from './sunken';
import type { SceneFootbridge, ScenePlatform } from './types';
import { armsAt, bends, besideRoad, levelWith, roomBy } from './walkers';
import type { Cache } from './walkers';

/** They go up the slope of a platform this far from the line, clear of the canopy's posts (m). */
export const SLOPE_OFF = 5.65;
/** From the path to a platform they keep so far from the line (m), and go no further over the grass than the second; or than the last, from a street. */
const FROM_LINE = 4.5, NO_PATH = 55;
export const OVER_GRASS = 60;
/** No path to a station is longer than this (m). */
export const PATH = 2000;
/** One that does not quite go to the station ends no further from it than this (m). */
export const SHORT = 8;
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** A road of a path to a station, from so far along to so far. */
export interface Leg { e: GEdge; from: number; to: number }
/**
 * The path to a station, from the street on: its roads, each from so far along to so far; where it comes from the street; and
 * the way over the grass from there to the foot of the platform's slope, and at which end of it that is; or the `stair` down from there to a platform below the street.
 * `over`: that is another platform, by its place in the station's list, and a footbridge leads on from it.
 */
export interface Access { legs: Leg[]; street: { node: number; path: GEdge } | { edge: GEdge; s: number; side: 1 | -1 }; grass: Vec2[]; end: 0 | 1; stair?: Stair; over?: number }
/** The paths from a place to the nearest street, the way one goes from the street; null if there is none. */
function pathTo(w: World, c: Cache, first: GEdge, start: number, paths: Map<number, GEdge[]>): Pick<Access, 'legs' | 'street'> | null {
  const back: Leg[] = [], seen = new Set<number>([start]), todo: { e: GEdge; node: number; gone: number; legs: Leg[] }[] = [];
  const add = (e: GEdge, from: number, gone: number, legs: Leg[]): void => {
    const total = polylineLength(e.pts), ahead = e.a === from, node = ahead ? e.b : e.a;
    if (gone + total <= PATH && !seen.has(node)) todo.push({ e, node, gone: gone + total, legs: [{ e, from: ahead ? total : 0, to: ahead ? 0 : total }, ...legs] });
  };
  add(first, start, 0, back);
  while (todo.length) {
    todo.sort((a, b) => a.gone - b.gone || a.e.id - b.e.id);
    const { e, node, gone, legs } = todo.shift()!;
    if (seen.has(node)) continue;
    seen.add(node);
    if (e.meets && node === e.a) {
      const edge = c.edges.get(e.meets.edge)!;
      return { legs, street: { edge, s: e.meets.s, side: projectToPolyline(edge.pts, e.pts[e.pts.length - 1]).side === 1 ? -1 : 1 } };
    }
    if (c.at.has(node) && armsAt(w, c, node)?.length) return { legs, street: { node, path: e } };
    for (const o of paths.get(node) ?? []) if (o !== e) add(o, node, gone, legs);
  }
  return null;
}

/** A point beside a platform's line, so far along and `off` from it, and how high the platform is there. */
export function onto(f: ScenePlatform, s: number, off: number): { at: Vec2; z: number; dir: Vec2 } {
  const { pt, dir } = pointAtChainage(f.pts, s);
  let i = 1, gone = 0;
  while (i + 1 < f.pts.length && gone + dist(f.pts[i - 1], f.pts[i]) < s) { gone += dist(f.pts[i - 1], f.pts[i]); i++; }
  const t = Math.max(0, Math.min(1, (s - gone) / (dist(f.pts[i - 1], f.pts[i]) || 1))), o = f.side * off;
  return { at: { x: pt.x - dir.y * o, y: pt.y + dir.x * o }, z: f.z[i - 1] + (f.z[i] - f.z[i - 1]) * t + PLATFORM.top, dir };
}
/** The ends of a platform, and the ways over the grass to each that are clear. */
function endsOf(w: World, f: ScenePlatform, all: ScenePlatform[], bridge: SceneFootbridge | null): { ends: { end: 0 | 1; foot: Vec2; ways: Vec2[][] }[]; clear(pts: Vec2[]): boolean } {
  const long = polylineLength(f.pts), ends = ([0, 1] as const).map((end) => {
    const top = onto(f, end ? long : 0, SLOPE_OFF), out = end ? 1 : -1;
    const before = (d: number): Vec2 => ({ x: top.at.x + top.dir.x * out * (SLOPE + d), y: top.at.y + top.dir.y * out * (SLOPE + d) });
    // or round the stair of the bridge
    return { end, foot: before(0.3), ways: [[before(0.3)], ...[5, 10, ...(bridge ? [18, 25] : [])].map((d) => [before(d), before(0.3)])] };
  });
  const [p0, p1] = ends.map((e) => e.foot), far = OVER_GRASS + 20, box = bbox([p0, p1]), wet = shapesBy(w.city.water, { minX: box.minX - far, maxX: box.maxX + far, minY: box.minY - far, maxY: box.maxY + far });
  const free = (a: Vec2, b: Vec2, last: boolean): boolean => {
    const n = Math.ceil(dist(a, b));
    for (let k = 0; k <= n; k++) {
      const p = lerp(a, b, n ? k / n : 0);
      for (const r of w.rail.query(around(p, FROM_LINE + SPREAD))) if (!r.tunnel && nearLine(r.pts, p, FROM_LINE + (islandsAt(w, r).length ? wideBy(w, r, projectToPolyline(r.pts, p).s) : 0)) && !beforeTrack(w, r, p)) return false;
      if (bridge && inStair(bridge, p, 0.3)) return false;
      // one on the other side of the line may start nearer to the station than this
      if (all.some((o) => onPlatform(o, p, 0.2) && (o === f || beyond(o, p) > 0)) && !(last && k === n)) return false;
      for (const q of w.plots.query(around(p, 0.6))) if (pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist < 0.5) return false;
      for (const r of w.roads.query(around(p, 10))) if (r.cls !== 'footpath' && nearLine(r.pts, p, r.width / 2)) return false;
      if (wet.some((b) => pointInPolygon(p, b.polygon))) return false;
    }
    return true;
  };
  // what cannot be come to at all is left out at once; an island is come to past the buffers only
  const open = ends.filter((e) => !f.island || e.end === 0).flatMap((e) => { const ways = e.ways.filter((x) => x.length === 1 ? free(e.foot, e.foot, true) : free(x[0], x[1], true)); return ways.length ? [{ ...e, ways }] : []; });
  return { ends: open, clear: (pts) => pts.every((q, k) => k === 0 || free(pts[k - 1], q, k === pts.length - 1)) };
}

/** From the pavement of a street close by, where no path leads to a platform; none if there is no such street. */
function accessFrom(w: World, c: Cache, f: ScenePlatform, all: ScenePlatform[], bridge: SceneFootbridge | null): Access[] {
  const { ends, clear } = endsOf(w, f, all, bridge);
  let best: Access | null = null, least = Infinity;
  for (const { end, foot, ways } of ends) for (const e of w.roads.query(around(foot, NO_PATH))) {
    if (e.streetId === undefined || e.bridge) continue;
    const total = polylineLength(e.pts);
    for (const side of [1, -1] as const) for (let s = 8; s < total - 8; s += 4) {
      const p = besideRoad(e, s, side * w.reach(e));
      if (dist(p, foot) > NO_PATH || dist(p, foot) >= least || !roomBy(w, c, e, side)) continue;
      const grass = ways.find((x) => clear([p, ...x]));
      if (grass) { best = { legs: [], street: { edge: e, s, side }, grass, end }; least = dist(p, foot); }
    }
  }
  return best ? [best] : [];
}

/** Over the grass from a path to one of the ends of a platform: the shortest way that is clear; null if there is none. */
function accessTo(w: World, f: ScenePlatform, all: ScenePlatform[], bridge: SceneFootbridge | null, way: Pick<Access, 'legs' | 'street'>, any = false, level = false): Access | null {
  const { ends, clear } = endsOf(w, f, all, bridge), total = way.legs.reduce((n, l) => n + Math.abs(l.to - l.from), 0);
  // `any`: the first that is found will do
  let best: Access | null = null, least = Infinity, left = 0;
  // back along the path from the station
  for (let i = way.legs.length - 1; i >= 0 && left < 160 && !(any && best); i--) {
    const l = way.legs[i], dir = l.to > l.from ? 1 : -1, len = Math.abs(l.to - l.from);
    for (let x = 0; x < len - 2 && !(any && best); x += 2) {
      const s = l.to - dir * x, p = pointAtChainage(l.e.pts, s).pt;
      for (const { end, foot, ways } of ends) {
        // straight there, or round the end of the line
        if (dist(p, foot) > OVER_GRASS || total - left - x + dist(p, foot) * 1.2 >= least) continue;
        for (const grass of ways) {
          const pts = [p, ...grass], d = pts.reduce((n, q, k) => n + (k ? dist(pts[k - 1], q) : 0), 0), length = total - left - x + d * 1.2 + (end ? 15 : 0);
          if (length >= least || !clear(pts)) continue;
          best = { legs: [...way.legs.slice(0, i), { ...l, to: s }], street: way.street, grass, end };
          least = length;
        }
      }
    }
    left += len;
  }
  // nor may the path itself cross a railway on the level, unless `level`
  if (best && !level) for (const { e, from, to } of best.legs) {
    if (e.bridge) continue;
    const pts = [pointAtChainage(e.pts, from).pt, ...bends(e, from, to, 0), pointAtChainage(e.pts, to).pt];
    if ([...w.rail.query(bbox(pts))].some((r) => levelWith(w, pts, r))) return null;
  }
  return best;
}

/**
 * The ways to a city's stations: to the door of a big one, and to each platform of another. `onFrom`: from a path to the nearest
 * platform, wherever that path comes from. `reached`: whether any of its platforms can
 * be come to, its footbridge being in the way or (sooner found) left out of account.
 */
export interface Accesses { onFrom(n: RailNode, e: GEdge): { k: number; a: Access } | null; waysTo(n: RailNode): Pick<Access, 'legs' | 'street'>[]; accessOf(n: RailNode): Access[][]; reached(n: RailNode, bridged: boolean): boolean }
const caches = new WeakMap<Cache, Accesses>();
export function accessesOf(w: World, c: Cache): Accesses {
  const known = caches.get(c);
  if (known) return known;
  const { city } = w, paths = new Map<number, GEdge[]>(), ways = new Map<number, Pick<Access, 'legs' | 'street'>[]>(), access = new Map<number, Access[][]>();
  for (const e of city.roads.edges) if (e.cls === 'footpath' && !e.within && e.a !== e.b) for (const n of [e.a, e.b]) { const l = paths.get(n); if (l) l.push(e); else paths.set(n, [e]); }
  const ends = [...paths].map(([id, l]) => ({ id, at: l[0].a === id ? l[0].pts[0] : l[0].pts[l[0].pts.length - 1] }));
  const waysTo = (n: RailNode): Pick<Access, 'legs' | 'street'>[] => {
    let l = ways.get(n.id);
    if (!l) {
      const at = n.hall ? hallPoint(n, 0, n.hall.side * (frontAt(n.hall.lanes.length, !!n.hall.up) + yardOf(n))) : n;
      const there = ends.filter((x) => dist(x.at, at) < 0.5);
      l = (there.length || n.hall || n.down ? there : ends.filter((x) => dist(x.at, at) < SHORT)).flatMap(({ id }) => paths.get(id)!.flatMap((e) => pathTo(w, c, e, id, paths) ?? []));
      ways.set(n.id, l);
    }
    return l;
  };
  /** Down to a platform below the street by its stair, from the end of the path to that. */
  const stairsTo = (n: RailNode, platform: number): Access[] => n.down!.stairs.filter((t) => t.platform === platform).flatMap((stair) => {
    const top = stairPoint(stair, STAIR.landing / 2, STAIR.over), e = city.roads.edges.find((x) => x.to === n.id && !x.within && dist(x.pts[x.pts.length - 1], top) < 0.5), way = e && pathTo(w, c, e, e.b, paths);
    return way ? [{ ...way, grass: [], end: stair.end, stair }] : [];
  });
  const accessOf = (n: RailNode): Access[][] => {
    let l = access.get(n.id);
    if (!l) {
      const all = platformsOf(w, n.id), bridge = footbridgeOf(w, n);
      l = all.map((f, i) => {
        if (n.down) return stairsTo(n, i);
        const by = waysTo(n).flatMap((way) => accessTo(w, f, all, bridge, way) ?? []);
        return by.length ? by : accessFrom(w, c, f, all, bridge);
      });
      if (bridge) { const own = l; l = own.map((x, i) => (x.length ? x : own[1 - i].map((a) => ({ ...a, over: 1 - i })))); }
      access.set(n.id, l);
    }
    return l;
  };
  const reached = (n: RailNode, bridged: boolean): boolean => {
    const all = platformsOf(w, n.id), bridge = bridged ? footbridgeOf(w, n) : null;
    return all.some((f) => waysTo(n).some((way) => accessTo(w, f, all, bridge, way, true)) || accessFrom(w, c, f, all, bridge).length > 0);
  };
  const onFrom = (n: RailNode, e: GEdge): { k: number; a: Access } | null => {
    const all = platformsOf(w, n.id), bridge = footbridgeOf(w, n), long = polylineLength(e.pts), back = dist(e.pts[0], n) < dist(e.pts[e.pts.length - 1], n);
    const way = { legs: [{ e, from: back ? long : 0, to: back ? 0 : long }], street: { node: back ? e.b : e.a, path: e } };
    let best: { k: number; a: Access } | null = null, least = Infinity;
    all.forEach((f, k) => {
      const a = accessTo(w, f, all, bridge, way, false, true);
      if (!a) return;
      const from = pointAtChainage(e.pts, a.legs[0].to).pt, length = Math.abs(a.legs[0].to - a.legs[0].from) + a.grass.reduce((s, p, i) => s + dist(i ? a.grass[i - 1] : from, p), 0);
      if (length < least) { best = { k, a }; least = length; }
    });
    return best;
  };
  const out = { onFrom, waysTo, accessOf, reached };
  caches.set(c, out);
  return out;
}
