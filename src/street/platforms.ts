// Station platforms: one beside the track at each station on the surface, where there is room for it. Worked out from the
// city, never from the viewpoint, and kept for it.
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, RailEdge, WaterBody } from '../model/types';
import { RAIL_BED, dipAt } from './cuttings';
import type { World } from './greenery';
import { uncut } from './ground';
import type { ScenePlatform } from './types';

/** A platform's edge and its back, from the middle of the track, and its top above the line's own height (m). */
export const PLATFORM = { near: 1.75, far: 4.75, top: 1.05 } as const;
/** Its length, the longest that there is room for, and how far from the station's middle it starts: clear of the canopy (m). */
const LENGTHS = [60, 45, 30, 20], GAPS = [6, 10, 16, 24];
/** At each end it slopes down to the ground (m). */
export const SLOPE = 4;
const STEP = 2.5, CLEAR = 0.6;
/** The ground beside it may rise this far over the track, and fall this far below it (m). */
const ABOVE = 0.7, BELOW = 2.5;

const caches = new WeakMap<City, Map<number, ScenePlatform | null>>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

const waters = new WeakMap<WaterBody, BBox>();
function nearWater(b: WaterBody, p: Vec2): boolean {
  let x = waters.get(b);
  if (!x) { x = bbox(b.polygon); waters.set(b, x); }
  return p.x > x.minX - 1 && p.x < x.maxX + 1 && p.y > x.minY - 1 && p.y < x.maxY + 1;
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

function build(w: World, node: { id: number; station: { name: string } }): ScenePlatform | null {
  const { city } = w, edges = city.rail.edges.filter((e) => !e.tunnel && !e.bridge && (e.a === node.id || e.b === node.id)).sort((a, b) => a.id - b.id);
  for (const length of LENGTHS) for (const gap of GAPS) for (const e of edges) {
    const back = e.a !== node.id, pts = back ? [...e.pts].reverse() : e.pts, total = polylineLength(pts);
    if (total < gap + length + SLOPE) continue;
    for (const side of [1, -1] as const) {
      const line: Vec2[] = [], z: number[] = [], foot: number[] = [];
      const n = Math.ceil(length / STEP);
      let ok = true;
      for (let k = 0; k <= n && ok; k++) {
        const s = gap + (k * length) / n, { pt, dir } = pointAtChainage(pts, s);
        const at = (off: number): Vec2 => ({ x: pt.x - dir.y * off, y: pt.y + dir.x * off });
        const bed = Math.max(uncut(city, pt), uncut(city, at(RAIL_BED)), uncut(city, at(-RAIL_BED)));
        const own = [PLATFORM.near, 2.75, 3.75, PLATFORM.far].map((o) => at(o * side)), land = own.map((p) => uncut(city, p));
        if (dipAt(city, e, back ? total - s : s) > 0.02 || Math.max(...land) > bed + ABOVE || Math.min(...land) < bed - BELOW || !own.every((p) => free(w, e, p))) { ok = false; break; }
        line.push(pt); z.push(bed); foot.push(Math.min(...land));
      }
      if (ok) return { name: node.station.name, pts: line, z, foot, side };
    }
  }
  return null;
}

/** The platform of the station at a railway node; null where there is no room, or the station is underground. */
export function platformOf(w: World, id: number): ScenePlatform | null {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let p = c.get(id);
  if (p === undefined) {
    const node = w.city.rail.nodes.find((n) => n.id === id);
    p = node?.station && !node.station.underground ? build(w, { id, station: node.station }) : null;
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
