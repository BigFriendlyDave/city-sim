// What holds the wires over the railway up: masts beside the track, and hangers from the arch of a big station. They belong to
// their railway edge, never to the viewpoint, and stand clear of what is there already.
import { onStair } from './sunken';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, RailEdge } from '../model/types';
import { riseAt } from './cuttings';
import { depotsOf, inDepot } from './depots';
import type { World } from './greenery';
import { ROOF, inHall } from './hall';
import { footbridgeOf, underBridge } from './footbridges';
import { islandsAt, wideBy } from './islands';
import { PLATFORM, onPlatform, platformsOf } from './platforms';
import { nearShape } from './near';

/** `s` along its edge, `off` to its left; `on` a platform or the ground; `both`: it holds the wire of the further track too. */
export interface PlacedMast { s: number; at: Vec2; off: number; on: 'ground' | 'platform'; both: boolean }
/** An edge's masts, and how far along it its wires are held, by masts or in a hall. */
export interface Held { masts: PlacedMast[]; at: number[]; hung: number[] }

/** From one pair to the next, and where else each may go along the track (m). */
const EVERY = 45, TRIES = [0, 3, -3, 6, -6, 9, -9, 12, -12];
/** From the middle of the line: beside the bed, and at the back of a platform (m). */
const BESIDE = 3.95, BACK = PLATFORM.far - 0.3;
/** What a mast keeps from buildings, from the kerb, from another railway's middle, from water, and from a platform's name (m). */
const WALL = 0.6, KERB = 0.8, TRACK = 3.6, WATER = 1, NAME = 3;
/** Where the wires hang from the arch, from the middle of the hall: at four of its ribs (m). */
const RIBS = [-0.75, -0.25, 0.25, 0.75].map((t) => t * ROOF);

const caches = new WeakMap<City, Map<number, Held>>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

function free(w: World, e: RailEdge, p: Vec2, up: boolean): boolean {
  if (projectToPolyline(e.pts, p).dist < BESIDE - 0.3) return false;
  if (depotsOf(w.city).some((d) => dist(d.at, p) < 300 && inDepot(d, p, 0.6))) return false;
  for (const o of w.rail.query(around(p, 5))) if (o !== e && !o.tunnel && projectToPolyline(o.pts, p).dist < TRACK) return false;
  if (up) return true;
  for (const r of w.roads.query(around(p, 20))) if (!r.within && projectToPolyline(r.pts, p).dist < w.reach(r) + KERB) return false;
  if (e.bridge) return true;
  for (const q of w.plots.query(around(p, 2))) if (q.type !== 'gap_site' && (pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist < WALL)) return false;
  return w.city.water.every((b) => !nearShape(b.polygon, p, WATER));
}

export function heldOf(w: World, e: RailEdge): Held {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  let out = c.get(e.id);
  if (out) return out;
  out = { masts: [], at: [], hung: [] };
  c.set(e.id, out);
  if (e.tunnel) return out;
  const total = polylineLength(e.pts), ends = w.city.rail.nodes.filter((n) => n.id === e.a || n.id === e.b), halls = ends.filter((n) => n.hall);
  const platforms = ends.flatMap((n) => (n.station && !n.station.underground ? platformsOf(w, n.id) : []));
  const stairs = ends.flatMap((n) => n.down?.stairs ?? []), bridges = ends.flatMap((n) => footbridgeOf(w, n) ?? []);
  // each lane of a hall starts at the far end of its platforms, and runs straight through it
  for (const n of halls) for (const x of RIBS) {
    const { along } = n.hall!, lane = n.hall!.lanes.find((l) => l.edge === e.id), [a] = e.pts;
    if (!lane) continue;
    const s = lane.end * (x - ((a.x - n.x) * along.x + (a.y - n.y) * along.y));
    if (s > 1 && s < total) out.hung.push(s);
  }
  const islands = islandsAt(w, e), n = Math.max(1, Math.round(total / EVERY));
  for (let k = 0; k < n; k++) {
    let best: PlacedMast[] = [];
    for (const t of TRIES) {
      const s = ((k + 0.5) * total) / n + t;
      if (s < 1 || s > total - 1) continue;
      const { pt, dir } = pointAtChainage(e.pts, s);
      if (halls.some((h) => inHall(h, pt, 3)) || islands.some((i) => (i.back ? total - s : s) < i.start + 2)) continue;
      const more = wideBy(w, e, s);
      const found = ([1, -1] as const).flatMap((side): PlacedMast[] => {
        const beside = (o: number): Vec2 => ({ x: pt.x - dir.y * o * side, y: pt.y + dir.x * o * side });
        const f = platforms.find((q) => onPlatform(q, beside(5 + more), -1.2)), off = f ? BACK : BESIDE + more, at = beside(off);
        if (f ? dist(f.pts[f.board?.at ?? f.pts.length >> 1], pt) < NAME : platforms.some((q) => onPlatform(q, at, 0.3))) return [];
        if (stairs.some((t) => onStair(t, at, 0.5)) || bridges.some((b) => underBridge(b, at, 0.25))) return [];
        return free(w, e, at, riseAt(w.city, e, s) > 0) ? [{ s, at, off: off * side, on: f ? 'platform' : 'ground', both: false }] : [];
      });
      if (found.length > best.length) best = found;
      if (best.length === 2) break;
    }
    if (best.length === 1) best[0].both = true;
    out.masts.push(...best);
  }
  out.at = [...new Set([...out.hung, ...out.masts.map((m) => m.s)])].sort((a, b) => a - b);
  return out;
}
