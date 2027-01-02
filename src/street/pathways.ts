// Paths to stations that cross the railway, or come to it so much along it that there is no way from them to a platform: where there
// is room they are laid again, on one side of the line all the way, and come straight up to the station.
import { dist, lerp, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, GEdge, GNode, RailEdge, RailNode } from '../model/types';
import { MinHeap } from '../transit/walk';
import { PATH, SHORT, accessesOf } from './access';
import { footbridgeOf } from './footbridges';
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
/** Where a line ends its track can begin this far from the station, past an island (islands.ts): a path may come along there (m). */
const NO_TRACK = 42;
/**
 * A path that is not so near to the line (the first) so far along from the station, nor comes so near to a line after that, is well laid; one
 * that is not so near as the second has no stair of a footbridge in the way either (m).
 */
const WIDE = 30, NARROW = 24, ASIDE = 40, BESIDE = 12;
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** Whether a path can go by p: `own` is the one that is laid again, from `start` to the station at `n`. */
function free(w: World, own: GEdge, start: Vec2, n: RailNode, p: Vec2, clear: number, ending: RailEdge | null): boolean {
  const { size } = w.city, leaving = dist(p, start) < AROUND, arriving = dist(p, n) < UP + 1, r = leaving ? LEAVES : clear;
  if (p.x < 0 || p.y < 0 || p.x > size || p.y > size) return false;
  for (const e of w.rail.query(around(p, r))) if (!e.tunnel && !(e === ending && dist(p, n) < NO_TRACK) && nearLine(e.pts, p, r)) return false;
  for (const q of w.plots.query(around(p, 3))) if (nearShape(q.footprint, p, own.width / 2 + 0.7)) return false;
  for (const e of w.roads.query(around(p, 20))) if (e !== own && !e.within && !(dist(p, start) < 14) && !(arriving && e.cls === 'footpath') && nearLine(e.pts, p, w.reach(e) + own.width / 2 + 1)) return false;
  for (const b of w.city.water) if (nearShape(b.polygon, p, 4)) return false;
  return !w.city.rail.nodes.some((o) => dist(o, p) < 400 && ((o.hall && inHall(o, p, 4)) || (o.hall?.depots ?? []).some((d) => inDepot(d, p, 4))));
}

/** The way from `start` straight up to one side of the line at a station, and on to `to` there; null if there is none that is not far too long. */
function route(w: World, own: GEdge, start: Vec2, to: Vec2, n: RailNode, up: Vec2, clear: number, ending: RailEdge | null): { pts: Vec2[]; length: number } | null {
  const goal = { x: n.x + up.x * UP, y: n.y + up.y * UP }, most = dist(start, n) * LONGER + 60;
  const ok = (p: Vec2): boolean => free(w, own, start, n, p, clear, ending), line = (a: Vec2, b: Vec2): boolean => { const k = Math.ceil(dist(a, b) / 1.5); for (let i = 0; i <= k; i++) if (!ok(lerp(a, b, k ? i / k : 0))) return false; return true; };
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
      if (done.has(q) || total >= (gone.get(q) ?? Infinity) || total + dist(at(q), goal) > most || !open(q) || !ok(lerp(at(k), at(q), 0.5))) continue;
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
  pts.push({ x: to.x, y: to.y });
  return { pts, length: pts.reduce((s, p, i) => s + (i ? dist(pts[i - 1], p) : 0), 0) };
}

/** A path from another street is looked for this far; it leaves the pavement this far from its middle at most, and from the ends of the street at least (m). */
const ROUND = 900, OUT = 9, CORNER = 6;
/** The shortest way to a station from any street that one can come from without going over a railway; from the pavement on. */
function wayRound(w: World, own: GEdge, n: RailNode, ups: Vec2[]): { pts: Vec2[]; meets: { edge: number; s: number } } | null {
  const ok = (p: Vec2): boolean => free(w, own, { x: -1e6, y: -1e6 }, n, p, CLEAR[1], null), line = (a: Vec2, b: Vec2): boolean => { const k = Math.ceil(dist(a, b) / 1.5); for (let i = 0; i <= k; i++) if (!ok(lerp(a, b, k ? i / k : 0))) return false; return true; };
  const half = Math.ceil(ROUND / GRID), wide = 2 * half + 1, at = (k: number): Vec2 => ({ x: n.x + ((k % wide) - half) * GRID, y: n.y + (Math.floor(k / wide) - half) * GRID });
  const gone = new Map<number, number>(), from = new Map<number, number>(), first = new Map<number, Vec2>(), done = new Set<number>(), known = new Map<number, boolean>(), heap = new MinHeap();
  const open = (k: number): boolean => { let o = known.get(k); if (o === undefined) { o = ok(at(k)); known.set(k, o); } return o; };
  for (const up of ups) {
    const goal = { x: n.x + up.x * UP, y: n.y + up.y * UP };
    if (!ok(goal)) continue;
    const i = Math.round((goal.x - n.x) / GRID) + half, j = Math.round((goal.y - n.y) / GRID) + half;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const k = (j + b) * wide + i + a, d = dist(goal, at(k)); if (d < (gone.get(k) ?? Infinity) && open(k) && line(goal, at(k))) { gone.set(k, d); first.set(k, goal); heap.push(d, k); } }
  }
  while (heap.size > 0) {
    const k = heap.pop();
    if (done.has(k)) continue;
    done.add(k);
    const p = at(k), kerb = kerbBy(w, p);
    if (kerb) {
      const way = [kerb.at, p];
      let q = k;
      for (let o = from.get(q); o !== undefined; o = from.get(q)) { way.push(at(o)); q = o; }
      way.push(first.get(q)!);
      const pts = [way[0], way[1]];
      for (let i = 1; i < way.length - 1;) { let j = way.length - 1; while (j > i + 1 && !line(way[i], way[j])) j--; pts.push(way[j]); i = j; }
      return { pts: [...pts, { x: n.x, y: n.y }], meets: kerb.meets };
    }
    const i = k % wide, j = Math.floor(k / wide), d = gone.get(k)!;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      if ((!a && !b) || i + a < 0 || i + a >= wide || j + b < 0 || j + b >= wide) continue;
      const q = (j + b) * wide + i + a, total = d + GRID * (a && b ? Math.SQRT2 : 1);
      if (done.has(q) || total >= (gone.get(q) ?? Infinity) || total > ROUND || !open(q) || !ok(lerp(at(k), at(q), 0.5))) continue;
      gone.set(q, total); from.set(q, k); first.delete(q); heap.push(total, q);
    }
  }
  return null;
}
/** The pavement right beside a place, if nothing is between. */
function kerbBy(w: World, p: Vec2): { at: Vec2; meets: { edge: number; s: number } } | null {
  for (const r of [...w.roads.query(around(p, 24))].sort((a, b) => a.id - b.id)) {
    if (r.bridge || r.streetId === undefined || r.cls === 'footpath' || r.cls === 'motorway') continue;
    const q = projectToPolyline(r.pts, p), out = w.reach(r);
    if (q.dist > out + OUT || q.dist < out || q.s < CORNER || q.s > polylineLength(r.pts) - CORNER) continue;
    const at = lerp(pointAtChainage(r.pts, q.s).pt, p, out / q.dist), k = Math.ceil(dist(at, p));
    if (Array.from({ length: k }, (_, i) => lerp(at, p, i / k)).every((o) => ![...w.plots.query(around(o, 2))].some((x) => nearShape(x.footprint, o, 1.3)) && ![...w.rail.query(around(o, 6))].some((x) => !x.tunnel && nearLine(x.pts, o, 6)))) return { at, meets: { edge: r.id, s: q.s } };
  }
  return null;
}

/** Whether a path to a station runs so near along the railway, or over it, that there may be no way from it to a platform: that is soon seen. */
function along(w: World, e: GEdge, n: Vec2, near: number): boolean {
  const pts = dist(e.pts[0], n) < SHORT ? e.pts : [...e.pts].reverse(), total = polylineLength(pts);
  for (let s = Math.min(ASIDE, total); s <= total; s += 20) {
    const p = pointAtChainage(pts, s).pt, r = s > ASIDE ? BESIDE : near;
    if (w.rail.query(around(p, r)).some((o) => !o.tunnel && nearLine(o.pts, p, r))) return true;
  }
  return false;
}

/** The paths of a city, laid out for the map, that are to be laid again: those of stations with no other way to any platform. */
export function movePaths(city: City): { roads: City['roads']; moved: Moved[] } {
  const w = worldOf(city), ways = accessesOf(w, cacheOf(w)), paths = city.roads.edges.filter((e) => e.cls === 'footpath' && !e.within && !e.meets && !e.bridge && e.to === undefined && e.a !== e.b), moved: Moved[] = [];
  const nodes: GNode[] = [], edges: GEdge[] = [];
  let nextNode = city.roads.nodes.reduce((m, x) => Math.max(m, x.id), 0) + 1, nextEdge = city.roads.edges.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  for (const n of city.rail.nodes) {
    if (!n.station || n.station.underground || n.hall || n.down) continue;
    const own = paths.filter((e) => !moved.some((m) => m.id === e.id) && [e.pts[0], e.pts[e.pts.length - 1]].some((p) => dist(p, n) < SHORT));
    if (!own.some((e) => along(w, e, n, WIDE))) continue;
    const close = own.filter((e) => along(w, e, n, NARROW)), all = platformsOf(w, n.id);
    // with one platform cut off there may be room for a footbridge once the path is out of the way
    const apart = (): boolean => all.length === 2 && !footbridgeOf(w, n) && ways.accessOf(n).some((l) => !l.length);
    if (all.length && ways.reached(n, false) && (!close.length || (ways.reached(n, true) && !apart()))) continue;
    const tracks = city.rail.edges.filter((e) => !e.tunnel && (e.a === n.id || e.b === n.id));
    // across the line there: the middle way, where it bends or others meet it
    let run = { x: 0, y: 0 };
    for (const e of tracks) { const [a, b] = e.a === n.id ? e.pts : [...e.pts].reverse(), l = dist(a, b), d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, s = d.x * run.x + d.y * run.y < 0 ? -1 : 1; run = { x: run.x + d.x * s, y: run.y + d.y * s }; }
    const l = dist(run, { x: 0, y: 0 });
    if (!l) continue;
    const ending = tracks.length === 1 && !tracks[0].bridge ? tracks[0] : null;
    // where a line ends, at the edge of the map, one may come from the side that it goes to
    const upsBy = (by: number[]): Vec2[] => [1, -1].flatMap((side) => by.map((on) => { const x = (-run.y * side + run.x * on) / l, y = (run.x * side + run.y * on) / l, k = dist({ x, y }, { x: 0, y: 0 }); return { x: x / k, y: y / k }; })), ups = upsBy(ending ? [0, 0.5, 0.8] : [0]);
    // or, if need be, past the buffers
    const tries: [Vec2[], RailEdge | null][] = [[ups, null], ...(ending ? [[upsBy([0, 0.5, 0.8, 2, 4]), ending] as [Vec2[], RailEdge]] : [])];
    // paths so near the line that there is no room for a platform all go from there
    for (const some of all.length ? [own] : close.map((e) => [e])) {
      let best = null as { e: GEdge; pts: Vec2[]; length: number } | null;
      for (const [from, past] of tries) for (const clear of best ? [] : CLEAR) {
        for (const e of some) for (const up of from) {
          const back = dist(e.pts[0], n) < SHORT, [start, to] = back ? [e.pts[e.pts.length - 1], e.pts[0]] : [e.pts[0], e.pts[e.pts.length - 1]], r = route(w, e, start, to, n, up, clear, past);
          if (r && r.length <= PATH && (!best || r.length < best.length)) best = { e, pts: back ? r.pts.reverse() : r.pts, length: r.length };
        }
        if (best) break;
      }
      if (best) { moved.push({ id: best.e.id, was: best.e.pts, pts: best.pts }); continue; }
      if (!all.length || ways.reached(n, true)) continue;
      // or there is one from another street, on this side of whatever is in the way
      const e = own[0], fresh = wayRound(w, e, n, ups);
      if (!fresh) continue;
      const id = nextNode++;
      nodes.push({ id, x: fresh.pts[0].x, y: fresh.pts[0].y });
      edges.push({ id: nextEdge++, a: id, b: dist(e.pts[0], n) < SHORT ? e.a : e.b, pts: fresh.pts, cls: 'footpath', width: 2, bridge: false, meets: fresh.meets });
    }
  }
  if (!moved.length && !edges.length) return { roads: city.roads, moved };
  const now = new Map(moved.map((m) => [m.id, m.pts]));
  return { roads: { nodes: [...city.roads.nodes, ...nodes], edges: [...city.roads.edges.map((e) => (now.has(e.id) ? { ...e, pts: now.get(e.id)! } : e)), ...edges] }, moved };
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
