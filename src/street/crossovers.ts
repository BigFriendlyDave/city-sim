// Where trains turn round: outside the platforms of a station that lines end at, the two tracks of a pair are joined, so that a
// train can come in to either platform and go out from it again. Worked out from the railway alone, and kept for the city.
import { polylineLength, projectToPolyline } from '../core/geom';
import type { City } from '../model/types';
import type { World } from './greenery';
import { ROOF, TRACKS } from './hall';
import { RAMP, islandOf } from './islands';
import { SLOPE, platformsOf } from './platforms';

/** From one track to the other takes this long along them, and starts this far from the platforms or the roof (m). */
const LONG = 30, CLEAR = 4;
/** At the edge of the map a line runs on out of the city: nothing turns round this near it, but at an island (m). */
const OUT = 200;

/** Between `from` and `to` metres from the end of an edge at a station `node`; `back`: that is the edge's last point. */
export interface Crossover { node: number; edge: number; from: number; to: number; back: boolean; hall: boolean }

/** How far over from its own track (1) to the other (-1) a train is, by the share of the way. */
export const across = (t: number): number => (t <= 0 ? 1 : t >= 1 ? -1 : 1 - 2 * t * t * (3 - 2 * t));

const caches = new WeakMap<City, Crossover[]>();
export function crossoversOf(w: World): Crossover[] {
  const { city } = w;
  let out = caches.get(city);
  if (out) return out;
  out = [];
  caches.set(city, out);
  const edges = new Map(city.rail.edges.map((e) => [e.id, e]));
  for (const n of city.rail.nodes) {
    if (!n.station || n.station.underground) continue;
    if (n.hall) {
      const from = TRACKS + ROOF + 2;
      for (const { edge } of n.hall.lanes) { const e = edges.get(edge)!; if (!e.bridge && !e.tunnel && polylineLength(e.pts) >= from + LONG) out.push({ node: n.id, edge, from, to: from + LONG, back: e.a !== n.id, hall: true }); }
      continue;
    }
    const here = city.rail.edges.filter((e) => e.a === n.id || e.b === n.id), e = here[0];
    if (here.length !== 1 || e.a === e.b || e.bridge || e.tunnel) continue;
    const island = islandOf(w, n);
    if (island) {
      const from = island.full + RAMP + CLEAR;
      out.push({ node: n.id, edge: e.id, from, to: from + LONG, back: island.back, hall: false });
      continue;
    }
    if (Math.min(n.x, n.y, city.size - n.x, city.size - n.y) < OUT) continue;
    const back = e.a !== n.id, pts = back ? [...e.pts].reverse() : e.pts, platforms = platformsOf(w, n.id);
    // one for each track
    if (platforms.length < 2) continue;
    const from = Math.max(...platforms.map((f) => Math.max(...f.pts.map((p) => projectToPolyline(pts, p).s)))) + SLOPE + CLEAR;
    if (from + LONG <= polylineLength(pts)) out.push({ node: n.id, edge: e.id, from, to: from + LONG, back, hall: false });
  }
  return out;
}
