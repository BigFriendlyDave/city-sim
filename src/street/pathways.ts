// Paths to stations that cross the railway, or come to it so much along it that there is no way from them to a platform: where there
// is room they are laid again, on one side of the line all the way, and come straight up to the station.
import { dist, lerp, pointAtChainage, polylineLength } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, GEdge, RailNode } from '../model/types';
import { MinHeap } from '../transit/walk';
import { PATH, accessesOf } from './access';
import type { World } from './greenery';
import { inHall } from './hall';
import { nearLine, nearShape } from './near';
import { platformsOf } from './platforms';
import { inDepot } from './depots';
import { worldOf } from './scene';
import { cacheOf } from './walkers';

/** A path that was laid again: as it was, and as it is. */
export interface Moved { id: number; was: Vec2[]; pts: Vec2[] }

/** The last of the way is straight up to the line, from this far off (m). */
const UP = 16;
/** So far from the line, if there is room, else so far; but nearer where it leaves the street, this far around (m). */
const CLEAR = [13, 9], LEAVES = 5, AROUND = 26;
/** Spacing of the points that it may go by, how far around the two ends they are looked for, and how much longer than straight it may be (m). */
const GRID = 6, MARGIN = 160, LONGER = 2.2;
/**
 * A path that is not so near to the line (the first) so far along from the station, nor comes so near to a line after that, is well laid; one
 * that is not so near as the second has no stair of a footbridge in the way either (m).
 */
const WIDE = 30, NARROW = 24, ASIDE = 40, BESIDE = 12;
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** Whether a path can go by p: `own` is the one that is laid again, from `start` to the station at `n`. */
function free(w: World, own: GEdge, start: Vec2, n: Vec2, p: Vec2, clear: number): boolean {
  const { size } = w.city, leaving = dist(p, start) < AROUND, arriving = dist(p, n) < UP + 1, r = leaving ? LEAVES : clear;
  if (p.x < 0 || p.y < 0 || p.x > size || p.y > size) return false;
  for (const e of w.rail.query(around(p, r))) if (!e.tunnel && nearLine(e.pts, p, r)) return false;
  for (const q of w.plots.query(around(p, 3))) if (nearShape(q.footprint, p, own.width / 2 + 0.7)) return false;
  for (const e of w.roads.query(around(p, 20))) if (e !== own && !e.within && !(dist(p, start) < 14) && !(arriving && e.cls === 'footpath') && nearLine(e.pts, p, w.reach(e) + own.width / 2 + 1)) return false;
  for (const b of w.city.water) if (nearShape(b.polygon, p, 4)) return false;
  return !w.city.rail.nodes.some((o) => dist(o, p) < 400 && ((o.hall && inHall(o, p, 4)) || (o.hall?.depots ?? []).some((d) => inDepot(d, p, 4))));
}

/** The way from `start` straight up to one side of the line at a station; null if there is none that is not far too long. */
function route(w: World, own: GEdge, start: Vec2, n: RailNode, up: Vec2, clear: number): { pts: Vec2[]; length: number } | null {
  const goal = { x: n.x + up.x * UP, y: n.y + up.y * UP }, most = dist(start, n) * LONGER + 60;
  const ok = (p: Vec2): boolean => free(w, own, start, n, p, clear), line = (a: Vec2, b: Vec2): boolean => { const k = Math.ceil(dist(a, b) / 1.5); for (let i = 0; i <= k; i++) if (!ok(lerp(a, b, k ? i / k : 0))) return false; return true; };
  if (!ok(goal)) return null;
  const x0 = Math.min(start.x, goal.x) - MARGIN, y0 = Math.min(start.y, goal.y) - MARGIN, wide = Math.ceil((Math.max(start.x, goal.x) + MARGIN - x0) / GRID) + 1, high = Math.ceil((Math.max(start.y, goal.y) + MARGIN - y0) / GRID) + 1;
  const at = (k: number): Vec2 => ({ x: x0 + (k % wide) * GRID, y: y0 + Math.floor(k / wide) * GRID }), known = new Map<number, boolean>();
  const open = (k: number): boolean => { let o = known.get(k); if (o === undefined) { o = ok(at(k)); known.set(k, o); } return o; };
  const gone = new Map<number, number>(), from = new Map<number, number>(), done = new Set<number>(), heap = new MinHeap();
  const by = (p: Vec2): number[] => { const i = Math.floor((p.x - x0) / GRID), j = Math.floor((p.y - y0) / GRID), out: number[] = []; for (let a = -1; a <= 2; a++) for (let b = -1; b <= 2; b++) { const k = (j + b) * wide + i + a; if (open(k) && line(p, at(k))) out.push(k); } return out; };
  for (const k of by(start)) { const d = dist(start, at(k)); gone.set(k, d); heap.push(d + dist(at(k), goal), k); }
  const ends = new Set(by(goal));
  let last = -1;
  while (heap.size > 0) {
    const k = heap.pop();
    if (done.has(k)) continue;
    done.add(k);
    if (ends.has(k)) { last = k; break; }
    const i = k % wide, j = Math.floor(k / wide), d = gone.get(k)!;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      if ((!a && !b) || i + a < 0 || i + a >= wide || j + b < 0 || j + b >= high) continue;
      const q = (j + b) * wide + i + a, total = d + GRID * (a && b ? Math.SQRT2 : 1);
      if (done.has(q) || total >= (gone.get(q) ?? Infinity) || total + dist(at(q), goal) > most || !open(q)) continue;
      gone.set(q, total); from.set(q, k); heap.push(total + dist(at(q), goal), q);
    }
  }
  if (last < 0) return null;
  const way = [goal];
  for (let k: number | undefined = last; k !== undefined; k = from.get(k)) way.push(at(k));
  way.push(start);
  way.reverse();
  // straight on wherever one can
  const pts = [way[0]];
  for (let i = 0; i < way.length - 1;) { let j = way.length - 1; while (j > i + 1 && !line(way[i], way[j])) j--; pts.push(way[j]); i = j; }
  pts.push({ x: n.x, y: n.y });
  return { pts, length: pts.reduce((s, p, i) => s + (i ? dist(pts[i - 1], p) : 0), 0) };
}

/** Whether a path to a station runs so near along the railway, or over it, that there may be no way from it to a platform: that is soon seen. */
function along(w: World, e: GEdge, n: Vec2, near: number): boolean {
  const pts = dist(e.pts[0], n) < 0.5 ? e.pts : [...e.pts].reverse(), total = polylineLength(pts);
  for (let s = Math.min(ASIDE, total); s <= total; s += 20) {
    const p = pointAtChainage(pts, s).pt, r = s > ASIDE ? BESIDE : near;
    if (w.rail.query(around(p, r)).some((o) => !o.tunnel && nearLine(o.pts, p, r))) return true;
  }
  return false;
}

/** The paths of a city, laid out for the map, that are to be laid again: those of stations with no other way to any platform. */
export function movePaths(city: City): { roads: City['roads']; moved: Moved[] } {
  const w = worldOf(city), ways = accessesOf(w, cacheOf(w)), paths = city.roads.edges.filter((e) => e.cls === 'footpath' && !e.within && !e.meets && !e.bridge && e.to === undefined && e.a !== e.b), moved: Moved[] = [];
  for (const n of city.rail.nodes) {
    if (!n.station || n.station.underground || n.hall || n.down) continue;
    const own = paths.filter((e) => !moved.some((m) => m.id === e.id) && [e.pts[0], e.pts[e.pts.length - 1]].some((p) => dist(p, n) < 0.5));
    if (!own.some((e) => along(w, e, n, WIDE)) || !platformsOf(w, n.id).length || (ways.reached(n, false) && (!own.some((e) => along(w, e, n, NARROW)) || ways.reached(n, true)))) continue;
    const tracks = city.rail.edges.filter((e) => !e.tunnel && (e.a === n.id || e.b === n.id));
    // across the line there: the middle way, where it bends or others meet it
    let run = { x: 0, y: 0 };
    for (const e of tracks) { const [a, b] = e.a === n.id ? e.pts : [...e.pts].reverse(), l = dist(a, b), d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, s = d.x * run.x + d.y * run.y < 0 ? -1 : 1; run = { x: run.x + d.x * s, y: run.y + d.y * s }; }
    const l = dist(run, { x: 0, y: 0 });
    if (!l) continue;
    // where a line ends, at the edge of the map, one may come from the side that it goes to
    const ups = [1, -1].flatMap((side) => (tracks.length > 1 ? [0] : [0, 0.5, 0.8]).map((on) => { const x = (-run.y * side + run.x * on) / l, y = (run.x * side + run.y * on) / l, k = dist({ x, y }, { x: 0, y: 0 }); return { x: x / k, y: y / k }; }));
    let best = null as { e: GEdge; pts: Vec2[]; length: number } | null;
    for (const clear of CLEAR) {
      for (const e of own) for (const up of ups) {
        const back = dist(e.pts[0], n) < 0.5, r = route(w, e, back ? e.pts[e.pts.length - 1] : e.pts[0], n, up, clear);
        if (r && r.length <= PATH && (!best || r.length < best.length)) best = { e, pts: back ? r.pts.reverse() : r.pts, length: r.length };
      }
      if (best) break;
    }
    if (best) moved.push({ id: best.e.id, was: best.e.pts, pts: best.pts });
  }
  if (!moved.length) return { roads: city.roads, moved };
  const now = new Map(moved.map((m) => [m.id, m.pts]));
  return { roads: { ...city.roads, edges: city.roads.edges.map((e) => (now.has(e.id) ? { ...e, pts: now.get(e.id)! } : e)) }, moved };
}

/** A walk, by the paths as they are laid now. */
export function rewalk(path: Vec2[], moved: readonly Moved[]): Vec2[] {
  let out = path;
  for (const { was, pts } of moved) for (const [a, b] of [[was, pts], [[...was].reverse(), [...pts].reverse()]]) {
    const i = out.findIndex((_, k) => a.every((p, j) => out[k + j] !== undefined && dist(out[k + j], p) < 0.01));
    if (i >= 0) out = [...out.slice(0, i), ...b, ...out.slice(i + a.length)];
  }
  return out;
}
