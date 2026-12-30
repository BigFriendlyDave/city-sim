import { bbox, dist, pointAtChainage, pointInPolygon, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot } from '../model/types';

// Some stations stand across the footpath to their platforms: the way in is through the building. It has an open doorway
// where the path meets each wall, and nobody stops inside. Worked out from the city, and stored nowhere.

/** A stretch of a footpath inside a station or close against its wall, in metres from its node a: nobody stops there. */
export interface Inside { from: number; to: number }
/** An open doorway in wall `wall` (footprint corner `wall` to the next), facing `out`. */
export interface Passage { at: Vec2; wall: number; out: Vec2 }

/** A doorway's middle keeps this far from the ends of its wall, and from the next doorway (m). */
const CLEAR = 1.2;
/** A path this close to a wall is too close to stand on: the view would go through it (m). */
const AGAINST = 1.5;
const SAMPLE = 0.5;
const CELL = 100;

interface Passages { inside: Map<number, Inside[]>; doors: Map<string, Passage[]> }
const cache = new WeakMap<City, Passages>();

export function passagesOf(city: City): Passages {
  let c = cache.get(city);
  if (c) return c;
  c = { inside: new Map(), doors: new Map() };
  cache.set(city, c);
  const stations = city.plots.filter((p) => p.type === 'station');
  if (!stations.length) return c;
  const grid = new SpatialGrid<Plot>(city.size, CELL);
  for (const p of stations) grid.insert(p, bbox(p.footprint));
  for (const e of [...city.roads.edges].sort((a, b) => a.id - b.id)) {
    if (e.cls !== 'footpath' || e.bridge) continue;
    const b = bbox(e.pts);
    for (const p of grid.query({ minX: b.minX - AGAINST, minY: b.minY - AGAINST, maxX: b.maxX + AGAINST, maxY: b.maxY + AGAINST })) {
      through(c, e, p);
      against(c, e, p);
    }
  }
  for (const l of c.inside.values()) l.sort((a, b) => a.from - b.from);
  return c;
}

function against(c: Passages, e: GEdge, plot: Plot): void {
  const ring = [...plot.footprint, plot.footprint[0]];
  let len = 0;
  for (let i = 1; i < e.pts.length; i++) len += dist(e.pts[i - 1], e.pts[i]);
  const n = Math.max(1, Math.ceil(len / SAMPLE)), l = c.inside.get(e.id) ?? [];
  let from = -1;
  for (let k = 0; k <= n + 1; k++) {
    const s = (k * len) / n, pt = k <= n ? pointAtChainage(e.pts, s).pt : null;
    const near = pt !== null && (pointInPolygon(pt, plot.footprint) || projectToPolyline(ring, pt).dist < AGAINST);
    if (near && from < 0) from = s;
    if (!near && from >= 0) { l.push({ from, to: ((k - 1) * len) / n }); from = -1; }
  }
  if (l.length) c.inside.set(e.id, l);
}

/** Finds where the path meets the station's walls, and puts a doorway at each place. */
function through(c: Passages, e: GEdge, plot: Plot): void {
  const F = plot.footprint, cuts: { s: number; wall: number }[] = [];
  let len = 0;
  for (let i = 1; i < e.pts.length; i++) {
    const a = e.pts[i - 1], b = e.pts[i], l = dist(a, b);
    F.forEach((p, wall) => {
      const q = F[(wall + 1) % F.length];
      const rx = b.x - a.x, ry = b.y - a.y, wx = q.x - p.x, wy = q.y - p.y, k = rx * wy - ry * wx;
      if (k === 0) return;
      const t = ((p.x - a.x) * wy - (p.y - a.y) * wx) / k, u = ((p.x - a.x) * ry - (p.y - a.y) * rx) / k;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) cuts.push({ s: len + t * l, wall });
    });
    len += l;
  }
  cuts.sort((a, b) => a.s - b.s || a.wall - b.wall);
  const marks = [{ s: 0, wall: -1 }, ...cuts, { s: len, wall: -1 }];
  for (let i = 1; i < marks.length; i++) {
    const a = marks[i - 1], b = marks[i];
    if (b.s - a.s < 1e-6 || !pointInPolygon(pointAtChainage(e.pts, (a.s + b.s) / 2).pt, F)) continue;
    for (const m of [a, b]) if (m.wall >= 0) door(c, plot, pointAtChainage(e.pts, m.s).pt, m.wall);
  }
}

function door(c: Passages, plot: Plot, at: Vec2, wall: number): void {
  const F = plot.footprint, p = F[wall], q = F[(wall + 1) % F.length], l = dist(p, q);
  if (l < 2 * CLEAR) return;
  const ux = (q.x - p.x) / l, uy = (q.y - p.y) / l;
  const t = Math.min(l - CLEAR, Math.max(CLEAR, (at.x - p.x) * ux + (at.y - p.y) * uy));
  const to = { x: p.x + ux * t, y: p.y + uy * t };
  const mx = F.reduce((s, v) => s + v.x, 0) / F.length - to.x, my = F.reduce((s, v) => s + v.y, 0) / F.length - to.y;
  const side = uy * mx - ux * my > 0 ? -1 : 1;
  let doors = c.doors.get(plot.id);
  if (!doors) c.doors.set(plot.id, (doors = []));
  if (!doors.some((d) => d.wall === wall && dist(d.at, to) < 2 * CLEAR)) doors.push({ at: to, wall, out: { x: uy * side, y: -ux * side } });
}
