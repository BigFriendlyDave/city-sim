// The names of the raised stations over the streets and paths that go under them: on both sides of the bridge, with an arrow to the entrance.
import { dist, lerp, segIntersect } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { RailNode } from '../model/types';
import type { World } from './greenery';
import { uncut } from './ground';
import { WALL, entranceOf, halfWide, hallGate } from './hall';
import type { SceneOverName } from './types';

/** The sign: how long it is, and how high its foot and its top are from the deck (m). */
export const OVERNAME = { long: 7.5, foot: -0.3, top: 0.7 } as const;
/** There is a name only where its foot is so far over the street, and where there is so much open sky before it (m). */
const ROOM = 4, OPEN = 9;
/** Two that face the same way are no nearer to each other than this (m). */
const APART = 14;
/** It may stand this far to one side of the middle of the street, in steps of so much (m). */
const ASIDE = 5, STEP = 1;
/** Clear of the entrance building by this (m). */
const DOOR = 1;

/** A side of a deck: its points, and its height at each. */
interface Side { line: { p: Vec2; out: Vec2; z: number }[] }
/** An eighth of a turn, in which the sine is this. */
const EIGHTH = 0.3826834323650898;

/** Which way an arrow points for who looks at a sign that faces `out`: -2 to the left, 0 straight on and 2 to the right; what lies behind is to the side that it is on. */
export function arrowTo(at: Vec2, out: Vec2, goal: Vec2): SceneOverName['arrow'] {
  const l = dist(at, goal) || 1, x = (goal.x - at.x) / l, y = (goal.y - at.y) / l, ahead = -(x * out.x + y * out.y), right = x * out.y - y * out.x;
  if (ahead < EIGHTH) return right < 0 ? -2 : 2;
  return Math.abs(right) < EIGHTH ? 0 : right < 0 ? -1 : 1;
}

/** The names over the streets and paths under the deck of a station, whose sides are `sides`; `inside` is the height of the deck over a point. */
export function overNames(w: World, n: RailNode, box: BBox, sides: Side[], inside: (p: Vec2) => number | null): SceneOverName[] {
  const out: SceneOverName[] = [], gate = hallGate(n), half = OVERNAME.long / 2, e = entranceOf(w.city, n), { along: a, side, lanes } = n.hall!, wall = halfWide(lanes.length) + 2 * WALL;
  // the entrance building is against one side
  const byDoor = (p: Vec2): boolean => { const dx = p.x - n.x, dy = p.y - n.y, x = (dx * a.x + dy * a.y) * e.end, y = (dy * a.x - dx * a.y) * side; return y > 0 && y < wall + e.deep + DOOR && x > -e.half - DOOR && x < e.far + DOOR; };
  for (const r of [...w.roads.query(box)].sort((p, q) => p.id - q.id)) {
    if (r.within || r.cls === 'motorway' || r.bridge) continue;
    for (const { line } of sides) for (let i = 1; i < line.length; i++) for (let k = 1; k < r.pts.length; k++) {
      const hit = segIntersect(line[i - 1].p, line[i].p, r.pts[k - 1], r.pts[k]);
      if (!hit) continue;
      const starts = [0];
      for (let j = 1; j < line.length; j++) starts.push(starts[j - 1] + dist(line[j - 1].p, line[j].p));
      const mid = starts[i - 1] + dist(line[i - 1].p, hit.pt), on = (s: number): { p: Vec2; z: number } => {
        let j = 1;
        while (j + 1 < line.length && starts[j] < s) j++;
        const t = (s - starts[j - 1]) / (starts[j] - starts[j - 1] || 1);
        return { p: lerp(line[j - 1].p, line[j].p, t), z: line[j - 1].z + (line[j].z - line[j - 1].z) * t };
      };
      for (let m = 0; m <= (2 * ASIDE) / STEP; m++) {
        const c = mid + (m % 2 ? 1 : -1) * Math.ceil(m / 2) * STEP;
        if (c - half < 0.2 || c + half > starts[starts.length - 1] - 0.2) continue;
        const from = on(c - half), to = on(c + half), l = dist(from.p, to.p), u = { x: (to.p.x - from.p.x) / l, y: (to.p.y - from.p.y) / l }, face = line[i - 1].out;
        const k1 = -u.y * face.x + u.x * face.y > 0 ? 1 : -1, o = { x: -u.y * k1, y: u.x * k1 }, centre = lerp(from.p, to.p, 0.5);
        // flat, though the side of the deck bends: clear of the furthest out of that
        let off = 0, ok = true;
        for (let d = -half; d <= half + 0.01; d += 0.5) {
          const q = on(c + d);
          off = Math.max(off, (q.p.x - centre.x) * o.x + (q.p.y - centre.y) * o.y);
          ok &&= q.z + OVERNAME.foot - uncut(w.city, q.p) > ROOM;
          for (const f of [0.6, 3, 6, OPEN]) ok &&= inside({ x: q.p.x + o.x * f, y: q.p.y + o.y * f }) === null;
          ok &&= !byDoor(q.p);
        }
        if (!ok || off > 0.6) continue;
        const pos = { x: centre.x + o.x * off, y: centre.y + o.y * off };
        if (out.some((q) => q.out.x * o.x + q.out.y * o.y > 0.7 && dist(q.at, pos) < APART)) break;
        // the line may climb there: it goes with that
        const turn = o.y * u.x - o.x * u.y > 0 ? 1 : -1, slope = ((to.z - from.z) / l) * turn;
        out.push({ name: n.station!.name, at: pos, out: o, z: (from.z + to.z) / 2, slope, arrow: arrowTo(pos, o, gate) });
        break;
      }
    }
  }
  return out;
}
