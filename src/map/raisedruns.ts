// Where the railway is over the streets, for the map: from a raised station until its lines are half way down.
import { dist, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City } from '../model/types';

/** The part of a line between two distances along it. */
function between(pts: Vec2[], from: number, to: number): Vec2[] {
  const out: Vec2[] = [];
  let gone = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], l = dist(a, b), at = (s: number): Vec2 => ({ x: a.x + ((b.x - a.x) * (s - gone)) / l, y: a.y + ((b.y - a.y) * (s - gone)) / l });
    if (l > 0 && gone + l > from && gone < to) {
      if (!out.length) out.push(at(Math.max(from, gone)));
      out.push(at(Math.min(to, gone + l)));
    }
    gone += l;
  }
  return out;
}

export function raisedRuns(city: City): Vec2[][] {
  const edges = new Map(city.rail.edges.map((e) => [e.id, e]));
  return city.rail.nodes.flatMap((n) => n.hall?.up?.rises ?? []).flatMap((r) => {
    const { pts } = edges.get(r.edge)!, far = (r.flat + r.long / 2 - r.at) * r.dir;
    const run = r.dir > 0 ? between(pts, 0, far) : between(pts, far, polylineLength(pts));
    return run.length > 1 ? [run] : [];
  });
}
