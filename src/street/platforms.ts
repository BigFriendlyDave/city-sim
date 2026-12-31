// Station platforms: one on each side of the tracks at each station on the surface, where there is room for them. Worked out from the
// city, never from the viewpoint, and kept for it.
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, RailEdge, RailNode, WaterBody } from '../model/types';
import { RAIL_BED, dipAt } from './cuttings';
import type { World } from './greenery';
import { uncut } from './ground';
import type { ScenePlatform } from './types';

/** A platform's edge and its back, from the middle of the line, and its top above the line's own height (m). */
export const PLATFORM = { near: 3.45, far: 6.45, top: 1.05 } as const;
/** Its length, the longest that there is room for, and how far from the station's middle it starts: clear of the canopy (m). */
const LENGTHS = [60, 45, 30, 20], GAPS = [6, 10, 16, 24];
/** At each end it slopes down to the ground (m). */
export const SLOPE = 4;
const STEP = 2.5, CLEAR = 0.6;
/** In a station whose lines all end there the platforms reach this far each way from its middle (m). */
export const HALL_PLATFORM = 38;
/** Two lines at a station that turn less than this between them (the cosine) share their platforms. */
const IN_LINE = 0.9;
/** The ground beside it may rise this far over the track, and fall this far below it (m). */
const ABOVE = 0.7, BELOW = 2.5;

const caches = new WeakMap<City, Map<number, ScenePlatform[]>>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

const waters = new WeakMap<WaterBody, BBox>();
/** Whether p is within r of the box round some water. */
export function nearWater(b: WaterBody, p: Vec2, r = 1): boolean {
  let x = waters.get(b);
  if (!x) { x = bbox(b.polygon); waters.set(b, x); }
  return p.x > x.minX - r && p.x < x.maxX + r && p.y > x.minY - r && p.y < x.maxY + r;
}

/** Whether p, a point of a platform beside edge e, has nothing there. */
function free(w: World, e: RailEdge, p: Vec2): boolean {
  for (const q of w.plots.query(around(p, 1))) if (pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist < CLEAR) return false;
  for (const r of w.roads.query(around(p, 20))) if (projectToPolyline(r.pts, p).dist < w.reach(r) + CLEAR) return false;
  for (const r of w.rail.query(around(p, 5))) if (r !== e && !r.tunnel && projectToPolyline(r.pts, p).dist < PLATFORM.near - 0.05) return false;
  // a bend in its own line
  if (projectToPolyline(e.pts, p).dist < PLATFORM.near - 0.05) return false;
  for (const b of w.city.water) if (nearWater(b, p) && (pointInPolygon(p, b.polygon) || projectToPolyline([...b.polygon, b.polygon[0]], p).dist < 1)) return false;
  return true;
}

interface Built { f: ScenePlatform; e: RailEdge; gap: number }
/** One of a station's platforms; the second is for trains the other way, and facing the first if it can. */
function build(w: World, node: { id: number; station: { name: string } }, on: RailEdge[], first?: Built): Built | null {
  const { city } = w, edges = on.filter((e) => !e.tunnel && !e.bridge && (e.a === node.id || e.b === node.id)).sort((a, b) => a.id - b.id);
  const gaps = first ? [first.gap, ...GAPS.filter((g) => g !== first.gap)] : GAPS;
  if (first) edges.sort((a, b) => Number(b === first.e) - Number(a === first.e) || a.id - b.id);
  for (const length of LENGTHS) for (const gap of gaps) for (const e of edges) {
    const back = e.a !== node.id, pts = back ? [...e.pts].reverse() : e.pts, total = polylineLength(pts);
    if (total < gap + length + SLOPE) continue;
    for (const side of [1, -1] as const) {
      if (first) { const a = wayOf(first.f), b = wayOf({ pts, side }); if (a.x * b.x + a.y * b.y >= 0) continue; }
      const line: Vec2[] = [], z: number[] = [], foot: number[] = [];
      const n = Math.ceil(length / STEP);
      let ok = true;
      for (let k = 0; k <= n && ok; k++) {
        const s = gap + (k * length) / n, { pt, dir } = pointAtChainage(pts, s);
        const at = (off: number): Vec2 => ({ x: pt.x - dir.y * off, y: pt.y + dir.x * off });
        const bed = Math.max(uncut(city, pt), uncut(city, at(RAIL_BED)), uncut(city, at(-RAIL_BED)));
        const own = [PLATFORM.near, 4.45, 5.45, PLATFORM.far].map((o) => at(o * side)), land = own.map((p) => uncut(city, p));
        if (dipAt(city, e, back ? total - s : s) > 0.02 || Math.max(...land) > bed + ABOVE || Math.min(...land) < bed - BELOW || !own.every((p) => free(w, e, p))) { ok = false; break; }
        line.push(pt); z.push(bed); foot.push(Math.min(...land));
      }
      if (ok) return { f: { name: node.station.name, pts: line, z, foot, side }, e, gap };
    }
  }
  return null;
}

/** The way that trains go which stop at a platform: they keep left, so it is on their left. */
export function wayOf(f: Pick<ScenePlatform, 'pts' | 'side'>): Vec2 {
  const [a, b] = f.pts;
  return { x: (a.x - b.x) * f.side, y: (a.y - b.y) * f.side };
}

/** Whether two platforms lie over each other. */
const meets = (f: ScenePlatform, g: ScenePlatform): boolean => {
  const over = (p: ScenePlatform): Vec2[] => p.pts.flatMap((a, i) => {
    const u = wayOf(p), l = dist(u, { x: 0, y: 0 }), at = (o: number): Vec2 => ({ x: a.x + (u.y / l) * o, y: a.y - (u.x / l) * o });
    return i % 2 ? [] : [at(PLATFORM.near), at(PLATFORM.far)];
  });
  const b = over(g);
  return over(f).some((p) => b.some((q) => dist(p, q) < 3));
};

/** The platforms of a station whose lines all end there: one each side of every pair of tracks. */
function hallPlatforms(city: City, node: RailNode, name: string): ScenePlatform[] {
  const { along, lanes } = node.hall!, pitch = 2 * PLATFORM.far, n = Math.ceil((2 * HALL_PLATFORM) / STEP);
  // in order from one side to the other, as they are numbered
  return lanes.flatMap((_, lane) => ([-1, 1] as const).map((side) => {
    const mid = (lane - (lanes.length - 1) / 2) * pitch, pts: Vec2[] = [], z: number[] = [], foot: number[] = [];
    for (let k = 0; k <= n; k++) {
      const x = -HALL_PLATFORM + (2 * HALL_PLATFORM * k) / n, at = (o: number): Vec2 => ({ x: node.x + along.x * x - along.y * (mid + o), y: node.y + along.y * x + along.x * (mid + o) });
      const land = [PLATFORM.near, 4.45, 5.45, PLATFORM.far].map((o) => uncut(city, at(o * side)));
      pts.push(at(0)); z.push(Math.max(...[0, RAIL_BED, -RAIL_BED].map((o) => uncut(city, at(o))))); foot.push(Math.min(...land));
    }
    // clear of the doors, half way along, and of whoever walks down the middle of two platforms back to back
    const outer = lane + side < 0 || lane + side >= lanes.length;
    return { name, pts, z, foot, side, board: { at: Math.round(n * (side > 0 ? 0.25 : 0.75)), back: outer ? 0.3 : 1.4 } };
  }));
}

/** The platforms of the station at a railway node, one for each way; fewer where there is no room, none underground. */
export function platformsOf(w: World, id: number): ScenePlatform[] {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let p = c.get(id);
  if (p === undefined) {
    const node = w.city.rail.nodes.find((n) => n.id === id);
    p = [];
    if (node?.hall && node.station) p = hallPlatforms(w.city, node, node.station.name);
    else if (node?.station && !node.station.underground) {
      const at = { id, station: node.station }, edges = w.city.rail.edges.filter((e) => e.a === id || e.b === id).sort((a, b) => a.id - b.id);
      // lines that go straight through each other share a pair; where some meet at an angle, each way has its own if there is room
      const from = (e: RailEdge): Vec2 => { const [a, b] = e.a === id ? e.pts : [...e.pts].reverse(), l = dist(a, b); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
      const ways: RailEdge[][] = [];
      for (const e of edges) {
        const d = from(e), way = ways.find(([o]) => { const q = from(o); return Math.abs(d.x * q.x + d.y * q.y) > IN_LINE; });
        if (way) way.push(e); else ways.push([e]);
      }
      const all: Built[] = [];
      for (const on of ways) {
        const one = build(w, at, on), two = one && build(w, at, on, one);
        for (const x of [one, two]) if (x && !all.some((o) => meets(x.f, o.f))) all.push(x);
      }
      p = all.map((x) => x.f);
    }
    p.forEach((f, k) => { f.node = id; f.number = k + 1; });
    c.set(id, p);
  }
  return p;
}

/** Whether p is on a platform or within `r` of it. */
export function onPlatform(f: ScenePlatform, p: Vec2, r: number): boolean {
  const b = bbox(f.pts), m = PLATFORM.far + r;
  if (p.x < b.minX - m || p.x > b.maxX + m || p.y < b.minY - m || p.y > b.maxY + m) return false;
  return projectToPolyline(f.pts, p).dist < m && f.pts.some((q) => dist(p, q) < m + STEP);
}
