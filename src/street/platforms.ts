// Station platforms: one on each side of the tracks at each station on the surface, where there is room for them. Worked out from the
// city, never from the viewpoint, and kept for it.
import { bbox, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { nearLine, nearShape } from './near';
import type { City, RailEdge, RailNode } from '../model/types';
import { RAIL_BED, dipAt, solidOf, sunkBy, sunkIn, wideAt } from './cuttings';
import type { Span } from './cuttings';
import type { World } from './greenery';
import { halvesOf, islandOf } from './islands';
import { uncut } from './ground';
import { HALL_PLATFORM, PLATFORM, SLOPE } from './platformsize';
import type { ScenePlatform } from './types';

export { HALL_PLATFORM, PLATFORM, SLOPE };
/** Its length, the longest that there is room for, and how far from the station's middle it starts: clear of the canopy (m). */
const LENGTHS = [60, 45, 30, 20], GAPS = [6, 10, 16, 24];
const STEP = 2.5, CLEAR = 0.6;
/** Two lines at a station that turn less than this between them (the cosine) share their platforms. */
const IN_LINE = 0.9;
/** The ground beside it may rise this far over the track, and fall this far below it (m). */
const ABOVE = 0.7, BELOW = 2.5;

/** What placing platforms needs to know of the city. */
export type Land = Pick<World, 'city' | 'plots' | 'roads' | 'rail' | 'reach'>;

const caches = new WeakMap<City, Map<number, ScenePlatform[]>>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** Whether p, a point of a platform beside edge e, has nothing there. */
function free(w: Land, e: RailEdge, p: Vec2, down: boolean, spans?: readonly Span[]): boolean {
  for (const q of w.plots.query(around(p, 1))) if (nearShape(q.footprint, p, CLEAR)) return false;
  for (const r of w.roads.query(around(p, 20))) if (!(down && (r.bridge || r.cls === 'footpath')) && nearLine(solidOf(r, spans), p, w.reach(r) + CLEAR)) return false;
  for (const r of w.rail.query(around(p, 5))) if (r !== e && !r.tunnel && nearLine(r.pts, p, PLATFORM.near - 0.05)) return false;
  // a bend in its own line
  if (nearLine(e.pts, p, PLATFORM.near - 0.05)) return false;
  for (const b of w.city.water) if (nearShape(b.polygon, p, 1)) return false;
  return true;
}

interface Built { f: ScenePlatform; e: RailEdge; gap: number }
/** One of a station's platforms; the second is for trains the other way, and facing the first if it can. */
function build(w: Land, node: { id: number; station: { name: string } }, on: RailEdge[], first?: Built): Built | null {
  const { city } = w, edges = on.filter((e) => !e.tunnel && !e.bridge && (e.a === node.id || e.b === node.id)).sort((a, b) => a.id - b.id);
  /** Down in a cutting, level and wide enough all along. */
  const deep = sunkBy(city, node.id), down = deep > 0, spans = sunkIn(city).get(node.id)?.spans;
  const from = down ? [...GAPS, 32] : GAPS, gaps = first ? [first.gap, ...from.filter((g) => g !== first.gap)] : from;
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
        const dip = dipAt(city, e, back ? total - s : s);
        if (Math.abs(dip - deep) > 0.02 || (down && !wideAt(city, e, back ? total - s : s)) || (!down && (Math.max(...land) > bed + ABOVE || Math.min(...land) < bed - BELOW)) || !own.every((p) => free(w, e, p, down, spans))) { ok = false; break; }
        line.push(pt); z.push(bed - dip); foot.push(down ? bed - dip - 0.2 : Math.min(...land));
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

/** The line's middle half way along a platform, and the way that trains go which stop at it. */
export function standOf(f: ScenePlatform): { mid: Vec2; way: Vec2 } {
  const i = Math.floor(f.pts.length / 2), mid = f.pts[i], way = wayOf(f);
  if (!f.island) return { mid, way };
  // it is on their right, and the line's middle is its back
  const l = dist(way, { x: 0, y: 0 }), a = f.pts[i - 1], k = (f.side * PLATFORM.far) / dist(a, mid);
  return { mid: { x: mid.x - (mid.y - a.y) * k, y: mid.y + (mid.x - a.x) * k }, way: { x: -way.x / l, y: -way.y / l } };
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
      const up = node.hall!.up;
      pts.push(at(0)); z.push(up ? up.z : Math.max(...[0, RAIL_BED, -RAIL_BED].map((o) => uncut(city, at(o))))); foot.push(up ? up.z - 0.1 : Math.min(...land));
    }
    // clear of the doors, half way along, and of whoever walks down the middle of two platforms back to back
    const outer = lane + side < 0 || lane + side >= lanes.length;
    return { name, pts, z, foot, side, board: { at: Math.round(n * (side > 0 ? 0.25 : 0.75)), back: outer ? 0.3 : 1.4 } };
  }));
}

/** A station's platforms beside its tracks, as many as there is room for. */
function besides(w: Land, { id }: RailNode, station: { name: string }): ScenePlatform[] {
  const at = { id, station }, edges = w.city.rail.edges.filter((e) => e.a === id || e.b === id).sort((a, b) => a.id - b.id);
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
  return all.map((x) => x.f);
}

/** The platforms of the station at a railway node, one for each way; fewer where there is no room, none underground. */
export function platformsOf(w: Land, id: number): ScenePlatform[] {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let p = c.get(id);
  if (p === undefined) {
    const node = w.city.rail.nodes.find((n) => n.id === id);
    p = [];
    if (node?.hall && node.station) p = hallPlatforms(w.city, node, node.station.name);
    else if (node?.station && !node.station.underground) {
      const island = islandOf(w, node);
      p = island ? halvesOf(w, node.station.name, island) : besides(w, node, node.station);
    }
    const down = sunkBy(w.city, id) > 0;
    p.forEach((f, k) => { f.node = id; f.number = k + 1; if (down) f.to = 6.95; });
    c.set(id, p);
  }
  return p;
}

/** How far from a platform's line p is, on the platform's side of it (m). */
export function beyond(f: ScenePlatform, p: Vec2): number {
  const { pt, dir } = pointAtChainage(f.pts, projectToPolyline(f.pts, p).s);
  return ((p.y - pt.y) * dir.x - (p.x - pt.x) * dir.y) * f.side;
}

/** Whether p is on a platform or within `r` of it. */
export function onPlatform(f: ScenePlatform, p: Vec2, r: number): boolean {
  const b = bbox(f.pts), m = PLATFORM.far + r;
  // the half of an island is on one side of its line only
  if (f.island) return projectToPolyline(f.pts, p).dist < m && beyond(f, p) > PLATFORM.near - r && f.pts.some((q) => dist(p, q) < m + STEP);
  if (p.x < b.minX - m || p.x > b.maxX + m || p.y < b.minY - m || p.y > b.maxY + m) return false;
  return projectToPolyline(f.pts, p).dist < m && f.pts.some((q) => dist(p, q) < m + STEP);
}
