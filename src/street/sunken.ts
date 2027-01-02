// A station that lies below the street in a cutting (street/cuttings.ts): the walls round it, and for each platform a stair at its
// back, up to a landing at the top of the wall, with a path from there to the nearest pavement. Laid out once, after the big
// stations (street/termini.ts), and only drawn: journeys go on using the city as it was generated.
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, GNode, Plot, RailEdge, RailNode, Stair } from '../model/types';
import { KERBS, bedAt, depthIn, sunkIn, trimmed, wallOf } from './cuttings';
import type { Dip } from './cuttings';
import { deckAt } from './deck';
import { uncut } from './ground';
import { nearLine, nearShape } from './near';
import { PLATFORM, platformsOf } from './platforms';
import type { Land } from './platforms';
import type { Awning, PitWall, ScenePlatform } from './types';
import type { World } from './greenery';

/** From the line's middle: the stair's inner side, its outer, and how far over the top of the wall its landing reaches (m). */
export const STAIR = { near: 5.3, far: 6.7, over: 9.6, landing: 1.5, rise: 0.17, tread: 0.28 } as const;
/** How thick the coping of a wall is, and a landing over the ground (m). */
export const COPING = 0.14;
/** It starts this far from the end of its platform, or further along if need be, and leaves this much of it beyond its foot (m). */
const END = 1.2, BEYOND = 6;
/** What it keeps from the side of a bridge (m). */
const BRIDGE = 0.6;
/** People walk along the platform here, past the stair (m from the line's middle). */
const LANE = 4.4;
/** A path's width, and what its middle keeps from the walls, buildings, other railways and water (m). */
const WIDTH = 2, EDGE = 2.4, WALL = 1.6, RAIL = 5, WATER = 2;
/** The grid that a path is looked for on, and the longest way (m). */
const CELL = 2, FAR = 200;
/** A path comes out on a pavement this far from the ends of its street, and no nearer to the kerb's line than this when it turns to it (m). */
const CORNER = 5, TURN = 2.6;
/** It leaves the landing straight on for this far (m). */
const OFF = 1.6;
const STEP = 1, LEAST = 0.35;

const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

interface Arm { e: RailEdge; dip: Dip; back: boolean; len: number; end: number }
/** A sunk station's lines, each as far as it is below the ground. */
function armsOf(city: City, id: number): Arm[] {
  return (sunkIn(city).get(id)?.dips ?? []).map(({ edge, dip }) => {
    const e = city.rail.edges.find((r) => r.id === edge)!, back = e.a !== id, len = polylineLength(e.pts);
    return { e, dip, back, len, end: back ? len - dip.from + dip.up : dip.to + dip.down };
  });
}
/** How far p is outside the walls along one of its lines: less than 0 inside. */
function beyond(a: Arm, p: Vec2): number {
  const q = projectToPolyline(a.e.pts, p), s = a.back ? a.len - q.s : q.s;
  return s > a.end - 2 && q.dist > 0 ? Math.max(q.dist - wallOf(a.dip, q.s), s - a.end) : q.dist - wallOf(a.dip, q.s);
}

/** The grass along the top of a wall, over the ragged edge of the ground: this wide, or less where something is in the way (m). */
const VERGE = [3.3, 2.4, 1.6, 0.8, 0.3];

/** The walls of a sunk station: along each of its lines, and round its middle where the lines leave a gap. */
export function wallsOf(w: Land, n: RailNode): PitWall[] {
  const { city } = w, arms = armsOf(city, n.id), out: PitWall[] = [], spans = sunkIn(city).get(n.id)?.spans;
  if (!arms.length) return out;
  type At = { p: Vec2; foot: number; out: Vec2 };
  const clear = (p: Vec2, own?: Arm): boolean => arms.every((a) => a === own || beyond(a, p) > -0.02);
  const vergeBy = ({ p, out: o }: At): { wide: number; z: number } => {
    const to = (d: number): Vec2 => ({ x: p.x + o.x * d, y: p.y + o.y * d });
    const wide = VERGE.find((d) => clear(to(d)) && ![...w.roads.query(around(to(d), 20))].some((r) => r.cls !== 'footpath' && !r.bridge && nearLine(r.pts, to(d), w.reach(r)))) ?? 0.3;
    return { wide, z: uncut(city, to(wide)) };
  };
  const trace = (at: (t: number) => At, t0: number, t1: number, step: number, own?: Arm): void => {
    let run: (At & { top: number; under: boolean })[] = [];
    const look = (t: number): (typeof run)[number] => {
      const q = at(t);
      let top = uncut(city, q.p), under = false;
      for (const r of w.roads.query(around(q.p, 20))) {
        if (!r.bridge) continue;
        const pr = projectToPolyline(r.pts, q.p), long = spans?.find((x) => x.edge === r.id);
        if (pr.dist < w.reach(r) + 0.1 || (long && nearLine(long.pts, q.p, w.reach(r) + 0.1))) { under = true; top = Math.min(top, uncut(city, q.p), deckAt(city, r.pts, pr.s)) - 0.75; }
      }
      return { ...q, top, under };
    };
    const end = (): void => {
      for (let i = 0; i + 1 < run.length;) {
        let k = i + 1;
        const under = run[i].under || run[k].under;
        while (k + 1 < run.length && (run[k].under || run[k + 1].under) === under) k++;
        const part = run.slice(i, k + 1);
        out.push({ pts: part.map((q) => q.p), out: part.map((q) => q.out), foot: part.map((q) => q.foot), top: part.map((q) => q.top), under, verge: under ? [] : part.map(vergeBy) });
        i = k;
      }
      run = [];
    };
    /** Where between a place that is clear and one that is not the wall ends. */
    const edge = (good: number, bad: number): number => { for (let k = 0; k < 8; k++) { const m = (good + bad) / 2; if (clear(at(m).p, own)) good = m; else bad = m; } return good; };
    const count = Math.ceil((t1 - t0) / step);
    let was: number | null = null, ok = false, last = false;
    for (let k = 0; k <= count; k++) {
      const t = t0 + ((t1 - t0) * k) / count, here = clear(at(t).p, own);
      if (here && !ok && was !== null) run.push(look(edge(t, was)));
      if (!here && ok) { run.push(look(edge(was!, t))); end(); }
      if (here) {
        const q = look(t);
        // the railing goes right up to a bridge
        if (ok && run.length && q.under !== last) {
          let a = was!, b = t;
          for (let j = 0; j < 7; j++) { const m = (a + b) / 2; if (look(m).under === last) a = m; else b = m; }
          run.push(look(a), look(b));
        }
        if (q.top - q.foot > LEAST || q.under) run.push(q); else end();
        last = q.under;
      }
      was = t; ok = here;
    }
    end();
  };
  for (const a of arms) for (const side of [1, -1] as const) {
    trace((t) => {
      const s = a.back ? a.len - t : t, { pt, dir } = pointAtChainage(a.e.pts, s), o = side * wallOf(a.dip, s);
      return { p: { x: pt.x - dir.y * o, y: pt.y + dir.x * o }, foot: bedAt(city, a.e, s) - depthIn(a.dip, s) - 0.3, out: { x: -dir.y * side, y: dir.x * side } };
    }, 0, a.end, STEP, a);
  }
  // round the middle, as a square turned eight ways
  const [a] = arms, s0 = a.back ? a.len : 0, r = wallOf(a.dip, s0), foot = bedAt(city, a.e, s0) - depthIn(a.dip, s0) - 0.3, d = pointAtChainage(a.e.pts, s0).dir, h = 0.7071067811865476;
  const ring = [[1, 0], [h, h], [0, 1], [-h, h], [-1, 0], [-h, -h], [0, -1], [h, -h], [1, 0]].map(([x, y]) => ({ x: d.x * x - d.y * y, y: d.y * x + d.x * y }));
  trace((t) => {
    const i = Math.min(7, Math.floor(t)), q = lerp(ring[i], ring[i + 1], t - i), l = Math.sqrt(q.x * q.x + q.y * q.y);
    return { p: { x: n.x + (q.x / l) * r, y: n.y + (q.y / l) * r }, foot, out: { x: q.x / l, y: q.y / l } };
  }, 0, 8, 0.1);
  return out;
}

/** A point of a stair: `x` metres on from where its landing starts, `off` from the middle of the line. */
export const stairPoint = (s: Stair, x: number, off: number): Vec2 => ({ x: s.at.x + s.along.x * x + s.out.x * off, y: s.at.y + s.along.y * x + s.out.y * off });

/** How far along a platform its boards are: that with the trains (map/clocks3d.ts), and its name in the middle; and what a stair keeps from each (m). */
export const boardsOf = (f: ScenePlatform): { s: number; clear: number }[] => {
  const n = f.pts.length, at = (i: number): number => projectToPolyline(f.pts, f.pts[i]).s;
  return [{ s: at(Math.max(1, Math.round((n - 1) * 0.25))), clear: 1.5 }, { s: at(Math.floor(n / 2)), clear: 2.3 }];
};
/** The part of its platform that a stair is on. */
export const spanOf = (s: Stair): [number, number] => { const to = s.s + (s.end ? -1 : 1) * (STAIR.landing + s.run); return [Math.min(s.s, to), Math.max(s.s, to)]; };

/** How high a platform is, so far along it. */
export function topAt(f: ScenePlatform, s: number): number {
  const n = f.z.length - 1, x = Math.max(0, Math.min(n, (s / polylineLength(f.pts)) * n)), i = Math.min(n - 1, Math.floor(x));
  return f.z[i] + (f.z[i + 1] - f.z[i]) * (x - i) + PLATFORM.top;
}

/** The stair so far from one end of a platform, if there is room. */
function stairAt(w: Land, f: ScenePlatform, k: number, end: 0 | 1, slide: number, over: Vec2[][]): Stair | null {
  const long = polylineLength(f.pts), s = end ? long - END - slide : END + slide, way = end ? -1 : 1, mid = pointAtChainage(f.pts, s + way * 5), along = { x: mid.dir.x * way, y: mid.dir.y * way };
  const out = { x: -mid.dir.y * f.side, y: mid.dir.x * f.side }, at = { x: mid.pt.x - along.x * 5, y: mid.pt.y - along.y * 5 };
  const st: Stair = { platform: k, s, end, at, along, out, top: 0, foot: 0, run: 0 };
  st.top = uncut(w.city, stairPoint(st, STAIR.landing / 2, STAIR.over)) + 0.05;
  // the platform may slope: how high it is where the steps come down to it depends on how many there are
  for (let k = 0; k < 3; k++) {
    st.foot = topAt(f, s + way * (STAIR.landing + st.run));
    st.run = Math.ceil((st.top - st.foot) / STAIR.rise) * STAIR.tread;
  }
  if (long < END + slide + STAIR.landing + st.run + BEYOND) return null;
  const [s0, s1] = spanOf(st);
  if (boardsOf(f).some((b) => b.s > s0 - b.clear && b.s < s1 + b.clear)) return null;
  for (let x = 0; x <= STAIR.landing + st.run + 1; x += 0.5) for (const off of [STAIR.near, STAIR.far, ...(x <= STAIR.landing ? [STAIR.over + 1] : [])]) {
    const p = stairPoint(st, x, off);
    for (const r of w.roads.query(around(p, 20))) if ((r.bridge || r.cls !== 'footpath') && nearLine(r.pts, p, w.reach(r) + BRIDGE)) return null;
    if (over.some((q) => nearLine(q, p, WIDTH / 2 + BRIDGE))) return null;
    for (const q of w.plots.query(around(p, 1))) if (nearShape(q.footprint, p, 0.4)) return null;
  }
  return st;
}

interface Way { pts: Vec2[]; long: number; meets?: { edge: number; s: number }; node?: number }
/** The shortest way over open ground, no longer than `most` ('longer' if there is none but it may be longer than that), from a landing to a pavement, or to the end of a path that led to the station. */
function wayFrom(w: Land, arms: Arm[], from: Vec2, ends: GNode[], most = FAR): Way | 'longer' | null {
  let cut = false;
  const known = new Map<number, boolean>(), W = Math.ceil((2 * FAR) / CELL), x0 = from.x - (W / 2) * CELL, y0 = from.y - (W / 2) * CELL;
  const wet = w.city.water.filter((b) => { const o = bbox(b.polygon); return from.x > o.minX - FAR && from.x < o.maxX + FAR && from.y > o.minY - FAR && from.y < o.maxY + FAR; });
  const { size } = w.city, free = (p: Vec2): boolean => {
    if (p.x < 0 || p.y < 0 || p.x > size || p.y > size || arms.some((a) => beyond(a, p) < EDGE)) return false;
    for (const r of w.roads.query(around(p, 20))) if (r.cls !== 'footpath' && nearLine(r.pts, p, w.reach(r))) return false;
    for (const q of w.plots.query(around(p, WALL))) if (q.type !== 'gap_site' && nearShape(q.footprint, p, WALL)) return false;
    for (const r of w.rail.query(around(p, RAIL))) if (!r.tunnel && !arms.some((a) => a.e === r) && nearLine(r.pts, p, RAIL)) return false;
    for (const a of arms) if (nearLine(a.e.pts, p, RAIL)) return false;
    return !wet.some((b) => nearShape(b.polygon, p, WATER));
  };
  const at = (k: number): Vec2 => ({ x: x0 + (k % W) * CELL, y: y0 + Math.floor(k / W) * CELL });
  const open = (k: number): boolean => { let o = known.get(k); if (o === undefined) { o = free(at(k)); known.set(k, o); } return o; };
  const straight = (a: Vec2, b: Vec2): boolean => { const n = Math.ceil(dist(a, b) / 0.7); for (let k = 0; k <= n; k++) if (!free(lerp(a, b, n ? k / n : 0))) return false; return true; };
  const start = (W / 2) * W + W / 2, gone = new Map<number, number>([[start, 0]]), prev = new Map<number, number>(), done = new Set<number>();
  if (!open(start)) return null;
  const rings: number[][] = [[start]]; // by how far they are, in tenths of a cell
  for (let d = 0; d < rings.length; d++) for (const k of (rings[d] ?? []).sort((a, b) => a - b)) {
    if (done.has(k) || gone.get(k) !== d) continue;
    done.add(k);
    const p = at(k), goal = goalBy(w, p, ends);
    if (goal) {
      const all: Vec2[] = [];
      for (let q: number | undefined = k; q !== undefined; q = prev.get(q)) all.push(at(q));
      all[all.length - 1] = from;
      // straight on wherever nothing is in the way
      const pts = [all[0]];
      for (let i = 0; i + 1 < all.length;) { let j = all.length - 1; while (j > i + 1 && !straight(all[i], all[j])) j--; pts.push(all[j]); i = j; }
      if (dist(goal.at, pts[0]) > 0.3) pts.unshift(goal.at);
      return { pts, long: (d * CELL) / 10, ...(goal.meets ? { meets: goal.meets } : { node: goal.node }) };
    }
    const i = k % W, j = Math.floor(k / W);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = i + dx, y = j + dy, to = y * W + x, far = d + (dx && dy ? 14 : 10);
      if ((!dx && !dy) || x < 1 || y < 1 || x >= W - 1 || y >= W - 1 || done.has(to) || (gone.get(to) ?? Infinity) <= far || (far * CELL) / 10 > FAR) continue;
      if ((far * CELL) / 10 >= most) { cut = true; continue; }
      if (!open(to)) continue;
      gone.set(to, far); prev.set(to, k);
      (rings[far] ??= []).push(to);
    }
  }
  return cut ? 'longer' : null;
}
/** The pavement or path's end that a place is right beside. */
function goalBy(w: Land, p: Vec2, ends: GNode[]): { at: Vec2; meets?: { edge: number; s: number }; node?: number } | null {
  const near = ends.find((n) => dist(n, p) < TURN);
  if (near) return { at: { x: near.x, y: near.y }, node: near.id };
  for (const r of [...w.roads.query(around(p, 20))].sort((a, b) => a.id - b.id)) {
    if (r.bridge || r.streetId === undefined || r.cls === 'footpath' || r.cls === 'motorway') continue;
    const q = projectToPolyline(r.pts, p), out = w.reach(r);
    if (q.dist > out + TURN || q.dist < out || q.s < CORNER || q.s > polylineLength(r.pts) - CORNER) continue;
    const { pt } = pointAtChainage(r.pts, q.s);
    return { at: lerp(pt, p, out / q.dist), meets: { edge: r.id, s: q.s } };
  }
  return null;
}

/** A city whose big stations are laid out, with the stairs of its sunk ones, and the paths to them in place of those that led onto the tracks. */
export function addStairs(city: City): { rail: City['rail']; roads: City['roads'] } {
  const sunk = sunkIn(city), rail = { ...city.rail, sunk: true as const };
  if (!sunk.size) return { rail, roads: city.roads };
  const grid = <T,>(list: readonly T[], box: (t: T) => BBox): SpatialGrid<T> => { const g = new SpatialGrid<T>(city.size, 100); for (const t of list) g.insert(t, box(t)); return g; };
  const w: Land = {
    city, plots: grid<Plot>(city.plots.filter((p) => p.type !== 'gap_site'), (p) => bbox(p.footprint)), roads: grid<GEdge>(city.roads.edges, (e) => bbox(e.pts)), rail: grid<RailEdge>(city.rail.edges, (e) => bbox(e.pts)),
    reach: (e) => e.width / 2 + KERBS[e.cls],
  };
  let nextNode = city.roads.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1, nextEdge = city.roads.edges.reduce((m, e) => Math.max(m, e.id), 0) + 1;
  const nodes: GNode[] = [], added: GEdge[] = [], altered = new Map<number, GEdge | null>(), down = new Map<number, NonNullable<RailNode['down']>>();
  const spot = (p: Vec2): number => { nodes.push({ id: nextNode, x: p.x, y: p.y }); return nextNode++; };
  for (const n of [...city.rail.nodes].sort((a, b) => a.id - b.id)) {
    const s = sunk.get(n.id);
    if (!s) continue;
    const arms = armsOf(city, n.id), stairs: Stair[] = [], ends: GNode[] = [], more: GEdge[] = [], changed = new Map<number, GEdge | null>();
    // a path that only goes over its lines has a bridge there
    const over: Vec2[][] = [];
    for (const pid of s.paths ?? []) {
      const r = city.roads.edges.find((e) => e.id === pid)!, total = polylineLength(r.pts), into = (x: number): boolean => { const p = pointAtChainage(r.pts, x).pt; return arms.some((a) => beyond(a, p) < 0.8); };
      let x0 = Infinity, x1 = -Infinity;
      for (let x = 0; x <= total; x += 0.25) if (into(x)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
      if (x1 < x0) continue;
      const part = (from: number, to: number): Vec2[] => trimmed(r.pts, from, to);
      const first = x0 > 0.5, last = x1 < total - 0.5, a = first ? spot(pointAtChainage(r.pts, x0).pt) : r.a, b = last ? spot(pointAtChainage(r.pts, x1).pt) : r.b, mid = part(first ? x0 : 0, last ? x1 : total);
      over.push(mid);
      changed.set(r.id, { ...r, a, b, pts: mid, bridge: true, to: n.id });
      if (first) more.push({ ...r, id: nextEdge++, b: a, pts: part(0, x0), to: n.id });
      if (last) more.push({ ...r, id: nextEdge++, a: b, pts: part(x1, total), to: n.id });
    }
    // the old path stops short of the pit, or goes if it only led into it
    for (const r of [...w.roads.query(around(n, 60))].sort((a, b) => a.id - b.id)) {
      if (r.cls !== 'footpath' || r.within || r.to !== undefined || altered.has(r.id) || changed.has(r.id) || !r.pts.some((p, i) => i > 0 && arms.some((a) => crossesPit(a, r.pts[i - 1], p)))) continue;
      const total = polylineLength(r.pts), into = dist(r.pts[0], n) < dist(r.pts[r.pts.length - 1], n), pts = into ? [...r.pts].reverse() : r.pts, clear = (x: number): boolean => { const p = pointAtChainage(pts, x).pt; return arms.every((a) => beyond(a, p) > EDGE) && ![...w.roads.query(around(p, 20))].some((o) => o.bridge && o.cls !== 'footpath' && nearLine(o.pts, p, w.reach(o) + 1)); };
      let keep = 0;
      while (keep < total && clear(keep)) keep += 0.5;
      if (keep < 4) { changed.set(r.id, null); continue; }
      const last = pointAtChainage(pts, keep - 0.5).pt, id = spot(last), kept: Vec2[] = [];
      let gone = 0;
      pts.forEach((p, i) => { if (i) gone += dist(pts[i - 1], p); if (gone < keep - 1) kept.push(p); });
      changed.set(r.id, { ...r, a: into ? r.b : r.a, b: id, pts: [...kept, last], to: n.id });
      ends.push({ id, x: last.x, y: last.y });
    }
    platformsOf(w, n.id).forEach((f, k) => {
      let best: { st: Stair; way: Way; slide: number } | null = null;
      for (const end of [0, 1] as const) {
        for (let slide = 0, tried = 0; slide < polylineLength(f.pts) && tried < 3; slide += 2) {
          const st = stairAt(w, f, k, end, slide, over);
          if (!st) continue;
          tried++;
          const way = wayFrom(w, arms, stairPoint(st, STAIR.landing / 2, STAIR.over + OFF), ends, best ? best.way.long + best.slide - slide : FAR);
          if (way === 'longer') break;
          if (!way) { slide += 4; continue; }
          if (!best || way.long + slide < best.way.long + best.slide - 1e-6) best = { st, way, slide };
          break;
        }
      }
      if (!best) return;
      const { st, way } = best;
      way.pts.push(stairPoint(st, STAIR.landing / 2, STAIR.over - 0.2));
      const name = n.station!.name, mid = (STAIR.near + STAIR.far) / 2, long = polylineLength(f.pts);
      stairs.push(st);
      const top = spot(way.pts[way.pts.length - 1]), base = { cls: 'footpath' as const, width: WIDTH, bridge: false, to: n.id };
      more.push({ id: nextEdge++, a: way.node ?? spot(way.pts[0]), b: top, pts: way.pts, ...base, ...(way.meets ? { meets: way.meets } : {}) });
      const foot = STAIR.landing + st.run, from = st.s, on = (x: number): { p: Vec2; z: number } => {
        const at = st.end ? from - x : from + x, { pt, dir } = pointAtChainage(f.pts, at), z = topAt(f, at);
        return { p: { x: pt.x - dir.y * f.side * LANE, y: pt.y + dir.x * f.side * LANE }, z };
      };
      const turn = on(foot + 1.2), below = spot(turn.p);
      const flight = [way.pts[way.pts.length - 1], stairPoint(st, STAIR.landing / 2, mid), stairPoint(st, STAIR.landing, mid), stairPoint(st, foot, mid), stairPoint(st, foot + 0.6, mid), turn.p];
      more.push({ id: nextEdge++, a: top, b: below, pts: flight, ...base, within: { name, level: [st.top, st.top, st.top, st.foot, st.foot, turn.z] } });
      // along the platform, each way from the foot of the stair
      for (const to of st.end ? [from - long + END, from - END] : [END - from, long - END - from]) {
        const a = foot + 1.2, steps = Math.max(1, Math.ceil(Math.abs(to - a) / 5)), list = Array.from({ length: steps + 1 }, (_, i) => on(a + ((to - a) * i) / steps));
        more.push({ id: nextEdge++, a: below, b: spot(list[steps].p), pts: list.map((q) => q.p), ...base, within: { name, level: list.map((q) => q.z) } });
      }
    });
    // one that nobody could get down to stays where it is
    if (!stairs.length) continue;
    down.set(n.id, { ...s, stairs });
    added.push(...more);
    for (const [id, e] of changed) altered.set(id, e);
  }
  return {
    rail: { ...rail, nodes: city.rail.nodes.map((n) => { const d = down.get(n.id); return d ? { ...n, down: d } : n; }) },
    roads: { nodes: [...city.roads.nodes, ...nodes], edges: [...city.roads.edges.flatMap((e) => { const c = altered.get(e.id); return c === null ? [] : [c ?? e]; }), ...added] },
  };
}

/** Whether p is on a stair, or within `r` of it. */
export function onStair(s: Stair, p: Vec2, r: number): boolean {
  const dx = p.x - s.at.x, dy = p.y - s.at.y, x = dx * s.along.x + dy * s.along.y, off = dx * s.out.x + dy * s.out.y;
  return x > -r && x < STAIR.landing + s.run + r && off > STAIR.near - r && off < STAIR.over + r;
}

/** The roof over part of a platform: how long, how far from the middle of the line it reaches, and how high it is over the platform (m). */
export const AWNING = { long: 14, near: 3.9, high: 3.35 } as const;
/** The awnings of a sunk station's platforms, each as near the middle as it can be, clear of stairs, masts, boards and bridges. `held` are its lines' masts. */
export function awningsOf(w: World, n: RailNode, held: Vec2[]): Awning[] {
  return platformsOf(w, n.id).flatMap((f) => {
    const long = polylineLength(f.pts), half = AWNING.long / 2, stairs = n.down?.stairs ?? [];
    const at = (s: number, off: number): Vec2 => { const { pt, dir } = pointAtChainage(f.pts, s); return { x: pt.x - dir.y * f.side * off, y: pt.y + dir.x * f.side * off }; };
    // the board with the trains has a clock on it, which stands higher than the roof (map/clocks3d.ts)
    const clock = at(boardsOf(f)[0].s, 5);
    const ok = (s: number): boolean => {
      for (let d = -half; d <= half; d++) for (const off of [AWNING.near, 5.3, 6.7]) {
        const p = at(s + d, off);
        if (stairs.some((t) => onStair(t, p, 0.6)) || held.some((m) => dist(m, p) < 1) || dist(clock, p) < 1.8) return false;
        for (const r of w.roads.query(around(p, 20))) if ((r.bridge || r.cls !== 'footpath') && nearLine(r.pts, p, w.reach(r) + 0.5)) return false;
      }
      return true;
    };
    for (let k = 0; k < long; k++) for (const s of [long / 2 + k / 2, long / 2 - k / 2]) {
      if (s < half + 1 || s > long - half - 1 || !ok(s)) continue;
      const steps = Array.from({ length: 6 }, (_, i) => s - half + (AWNING.long * i) / 5);
      return [{ pts: steps.map((x) => pointAtChainage(f.pts, x).pt), z: steps.map((x) => topAt(f, x)), side: f.side }];
    }
    return [];
  });
}

/** Whether a stretch of a path comes into a pit. */
function crossesPit(a: Arm, p: Vec2, q: Vec2): boolean {
  const n = Math.max(1, Math.ceil(dist(p, q)));
  for (let k = 0; k <= n; k++) if (beyond(a, lerp(p, q, k / n)) < 0) return true;
  return false;
}
/** Whether p is inside the walls of a sunk station. */
export const inPit = (city: City, id: number, p: Vec2): boolean => armsOf(city, id).some((a) => beyond(a, p) < 0);
