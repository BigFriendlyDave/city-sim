// Island platforms: where a line ends, its two tracks spread apart round one platform, which people walk on to past the buffers.
// Worked out from the city, and kept for it.
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, RailEdge, RailNode } from '../model/types';
import { RAIL_BED, dipAt, sunkBy } from './cuttings';
import { depotsOf, inDepot } from './depots';
import { uncut } from './ground';
import { nearLine, nearShape } from './near';
import { PLATFORM, SLOPE } from './platformsize';
import type { Land } from './platforms';
import type { ScenePlatform } from './types';

/** How much further out each track runs beside an island: its edges are as far from the trains as any platform's (m). */
export const SPREAD = 3.05;
/** The tracks take this long to spread, and a train that turns round needs this much beyond that to change tracks (m). */
export const RAMP = 45;
const TURN = 34;
/** The platform's length, and how far from the station's node it starts (m). */
const LENGTHS = [60, 45], GAPS = [8, 12, 18, 26, 36, 50];
/** The track ends this far before the platform itself, whose slope comes up between the buffers (m). */
const BEFORE = 5;
const STEP = 2.5;
/** What the tracks keep from anything else, and from the next station or meeting of lines on the same edge (m). */
const CLEAR = 0.6, NEXT = 80, JOIN = 10;
/** From the middle of a track to what may stand beside it, and how near another railway may come to that (m). */
const SIDE = 2.25, TRACK = 3.4;
/** The ground may rise this far over the track, and fall this far below it (m). */
const ABOVE = 0.7, BELOW = 2.5;
/** All of it is at least this far inside the edge of the map, where the lines end (m). */
const IN = 1;

/** An island at the end of a line: the middle of it; `start` and `full` metres from the node its tracks begin, and begin to come together. */
export interface Island { node: number; edge: number; back: boolean /* the edge ends at the node */; pts: Vec2[]; start: number; full: number }

const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
/** How much further out than elsewhere a track is, `d` metres from an island's node (m). */
export function spreadAt(i: { full: number }, d: number): number {
  const t = (d - i.full) / RAMP;
  return t <= 0 ? SPREAD : t >= 1 ? 0 : SPREAD * (1 - t * t * (3 - 2 * t));
}

const caches = new WeakMap<City, Map<number, Island | null>>();
/** The island at a station, if it is where a line ends and there is room. */
export function islandOf(w: Land, n: RailNode): Island | null {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let out = c.get(n.id);
  if (out === undefined) { out = place(w, n); c.set(n.id, out); }
  return out;
}

function place(w: Land, n: RailNode): Island | null {
  const { city } = w;
  if (!n.station || n.station.underground || n.hall || sunkBy(city, n.id) > 0) return null;
  const on = city.rail.edges.filter((e) => e.a === n.id || e.b === n.id), [e] = on;
  if (on.length !== 1 || e.a === e.b || e.tunnel || e.bridge) return null;
  const back = e.a !== n.id, pts = back ? [...e.pts].reverse() : e.pts, long = polylineLength(pts), other = back ? e.a : e.b;
  const next = city.rail.nodes.find((x) => x.id === other)?.station ? NEXT : JOIN;
  for (const length of LENGTHS) for (const gap of GAPS) {
    const full = gap + length + SLOPE, start = gap - BEFORE, need = full + RAMP + TURN;
    if (need + next > long || depotsOf(city).some((d) => d.edge === e.id && d.cross.some((s) => (back ? long - s : s) < need + 5))) continue;
    if (!fits(w, e, pts, back, start, full)) continue;
    const k = Math.ceil(length / STEP);
    return { node: n.id, edge: e.id, back, start, full, pts: Array.from({ length: k + 1 }, (_, i) => pointAtChainage(pts, gap + (i * length) / k).pt) };
  }
  return null;
}

/** Whether the tracks can lie so, from `start` metres from the station on. */
function fits(w: Land, e: RailEdge, pts: Vec2[], back: boolean, start: number, full: number): boolean {
  const { city } = w, total = polylineLength(pts), depots = depotsOf(city);
  let was: Vec2 | null = null;
  for (let s = start; s <= full + RAMP; s += STEP) {
    const { pt, dir } = pointAtChainage(pts, s), more = spreadAt({ full }, s), at = (o: number): Vec2 => ({ x: pt.x - dir.y * o, y: pt.y + dir.x * o });
    if (dipAt(city, e, back ? total - s : s) !== 0) return false;
    // no bend that a train could not stand along
    if (was && was.x * dir.x + was.y * dir.y < 0.995) return false;
    was = dir;
    const bed = bedOf(city, at, more), from = s <= full ? 0 : 1.7 + SIDE, to = 1.7 + SIDE + more, n = Math.max(1, Math.ceil((to - from) / 1.5));
    for (const side of [1, -1]) for (let k = 0; k <= n; k++) {
      const p = at(side * (from + ((to - from) * k) / n)), land = uncut(city, p);
      if (Math.min(p.x, p.y, city.size - p.x, city.size - p.y) < IN || land > bed + ABOVE || land < bed - BELOW) return false;
      for (const q of w.plots.query(around(p, 1))) if (nearShape(q.footprint, p, CLEAR)) return false;
      // a path may cross the tracks where they spread, but not the platform
      for (const r of w.roads.query(around(p, 20))) if (!(r.cls === 'footpath' && s > full) && nearLine(r.pts, p, w.reach(r) + CLEAR)) return false;
      for (const r of w.rail.query(around(p, 5))) if (r !== e && !r.tunnel && nearLine(r.pts, p, TRACK)) return false;
      if (city.water.some((b) => nearShape(b.polygon, p, 1)) || depots.some((d) => dist(d.at, p) < 300 && inDepot(d, p, 1))) return false;
    }
  }
  return true;
}

/** The height of the line there: level across, on the higher side's ground. */
const bedOf = (city: City, at: (o: number) => Vec2, more: number): number => Math.max(...[0, RAIL_BED + more, -RAIL_BED - more].map((o) => uncut(city, at(o))));

/** An island in two halves, back to back: each as a platform beside a line on its own track's side. */
export function halvesOf({ city }: Land, name: string, i: Island): ScenePlatform[] {
  const last = i.pts.length - 1;
  const mid = i.pts.map((p, k) => { const a = i.pts[Math.max(0, k - 1)], b = i.pts[Math.min(last, k + 1)], l = dist(a, b); return (o: number): Vec2 => ({ x: p.x - ((b.y - a.y) / l) * o, y: p.y + ((b.x - a.x) / l) * o }); });
  const z = mid.map((at) => bedOf(city, at, SPREAD));
  return ([1, -1] as const).map((side): ScenePlatform => ({
    name, side, z, island: true, pts: mid.map((at) => at(-PLATFORM.far * side)),
    foot: mid.map((at, k) => Math.min(z[k], ...[0, 1, 2, 3].map((o) => uncut(city, at(-o * side))))),
    board: { at: Math.round(last * (side > 0 ? 0.35 : 0.65)), back: 0.25 },
  }));
}

/** Places along the tracks that spread round an island, so far from its node, near enough together for a circle round each to cover them (m). */
export const spreadAlong = (i: Island): number[] => Array.from({ length: Math.ceil((i.full + RAMP - i.start) / STEP) }, (_, k) => i.start + k * STEP);

const wides = new WeakMap<City, Map<number, Island[]>>();
/** The islands at the ends of a railway edge, round which its tracks spread. */
export function islandsAt(w: Land, e: RailEdge): Island[] {
  let c = wides.get(w.city);
  if (!c) { c = new Map(); wides.set(w.city, c); }
  let out = c.get(e.id);
  if (!out) { out = w.city.rail.nodes.filter((n) => n.id === e.a || n.id === e.b).flatMap((n) => islandOf(w, n) ?? []); c.set(e.id, out); }
  return out;
}

/** From the end of the track to the back of the buffers, and how far to either side of the middle one can walk between them (m). */
const BUFFERS = 2.2, BETWEEN = 3.2;
/** Whether p, beside a railway or on it, is before an island's buffers or between them, where there is no track. */
export function beforeTrack(w: Land, e: RailEdge, p: Vec2): boolean {
  return islandsAt(w, e).some((i) => {
    const q = projectToPolyline(e.pts, p), s = i.back ? polylineLength(e.pts) - q.s : q.s;
    return s < i.start - BUFFERS || (s < i.start + BEFORE && q.dist < BETWEEN);
  });
}

/** How much further out than elsewhere an edge's two tracks are, `s` metres along it (m). */
export function wideBy(w: Land, e: RailEdge, s: number): number {
  return Math.max(0, ...islandsAt(w, e).map((i) => spreadAt(i, i.back ? polylineLength(e.pts) - s : s)));
}
