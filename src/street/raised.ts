// A big station that is raised over the streets (street/termini.ts), and the viaducts that its lines come down on: where their
// walls stand, which stop short of every street and path that goes under, the deck on them, and the parapets along it.
import { bbox, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, GEdge, RailNode } from '../model/types';
import { bedAt, riseAt } from './cuttings';
import { uncut } from './ground';
import { DECK, ROOF, TRACKS, WALL, halfWide, hallPoint } from './hall';
import { nearLine } from './near';
import type { World } from './greenery';
import { overNames } from './overnames';
import type { SceneDeck } from './types';

/** From the middle of a line to the outside of its viaduct (m). */
export const VIADUCT = 4.4;
/** What is no higher than this over the ground has no walls (m). */
const LOW = 0.35;
/** A street or a path goes under where there is so much room for it; its opening is wider than it by so much each side (m). */
const ROOM = 3, BESIDE = 0.6;
const STEP = 2, FINE = 0.5, SUNK = 0.6;

/** The deck ends a hair beyond the floor on it, and is that much wider than the walls (m). */
const HAIR = 0.06, FAR = ROOF + HAIR;

interface Spot { p: Vec2; dir: Vec2; z: number; d: number }
interface Region { inside: (p: Vec2, r?: number) => number | null; ring: { line: { p: Vec2; out: Vec2; z: number }[]; wall: boolean }[]; slab: SceneDeck['slabs'][number] }
interface Raised { regions: Region[]; box: BBox; deck: SceneDeck }

const caches = new WeakMap<City, Map<number, Raised>>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** The lines of a raised station from its roof to where they are on the ground. */
function linesOf(city: City, n: RailNode): Spot[][] {
  const out: Spot[][] = [], lanes = new Set(n.hall!.lanes.map((l) => l.edge));
  for (const r of n.hall!.up!.rises) {
    if (lanes.has(r.edge)) out.push([]);
    const e = city.rail.edges.find((x) => x.id === r.edge)!, len = polylineLength(e.pts), at = (d: number): number => (d - r.at) * r.dir, list = out[out.length - 1];
    const from = Math.max(ROOF - TRACKS, r.dir > 0 ? r.at : r.at - len), to = Math.min(r.flat + r.long, r.dir > 0 ? r.at + len : r.at), steps = Math.max(1, Math.ceil((to - from) / STEP));
    for (let k = list.length ? 1 : 0; k <= steps && to > from; k++) {
      const d = from + ((to - from) * k) / steps, s = Math.max(0, Math.min(len, at(d))), { pt, dir } = pointAtChainage(e.pts, s), up = riseAt(city, e, s);
      if (up < LOW) break;
      list.push({ p: pt, dir: { x: dir.x * r.dir, y: dir.y * r.dir }, z: bedAt(city, e, s) + up, d });
    }
  }
  return out.filter((l) => l.length > 1);
}

function along(line: Spot[]): Region {
  const pts = line.map((s) => s.p), side = (k: 1 | -1): { p: Vec2; out: Vec2; z: number }[] => line.map(({ p, dir, z }) => ({ p: { x: p.x - dir.y * VIADUCT * k, y: p.y + dir.x * VIADUCT * k }, out: { x: -dir.y * k, y: dir.x * k }, z }));
  const box = bbox(pts), left = side(1), right = side(-1), total = polylineLength(pts), starts = [0];
  for (let i = 1; i < pts.length; i++) starts.push(starts[i - 1] + dist(pts[i - 1], pts[i]));
  return {
    inside: (p, r = 0) => {
      const m = VIADUCT + r;
      if (p.x < box.minX - m || p.x > box.maxX + m || p.y < box.minY - m || p.y > box.maxY + m) return null;
      const q = projectToPolyline(pts, p);
      if (q.dist > m || (q.s > total - 0.01 && r <= 0)) return null;
      const i = Math.max(1, starts.findIndex((s) => s >= q.s)), t = (q.s - starts[i - 1]) / (starts[i] - starts[i - 1] || 1);
      return line[i - 1].z + (line[i].z - line[i - 1].z) * Math.max(0, Math.min(1, t));
    },
    ring: [{ line: left, wall: true }, { line: right, wall: true }], slab: { left: left.map((q) => q.p), right: right.map((q) => q.p), z: line.map((s) => s.z) },
  };
}

function under(n: RailNode): Region {
  const { along: a, lanes, up } = n.hall!, w = halfWide(lanes.length) + 2 * WALL + HAIR, z = up!.z, at = (x: number, y: number): Vec2 => hallPoint(n, x, y);
  const run = (x0: number, y0: number, x1: number, y1: number, out: Vec2): { p: Vec2; out: Vec2; z: number }[] => {
    const k = Math.ceil((Math.abs(x1 - x0) + Math.abs(y1 - y0)) / STEP);
    return Array.from({ length: k + 1 }, (_, i) => ({ p: at(x0 + ((x1 - x0) * i) / k, y0 + ((y1 - y0) * i) / k), out, z }));
  };
  const end = (e: 1 | -1) => ({ line: run(e * FAR, -w, e * FAR, w, { x: a.x * e, y: a.y * e }), wall: true }), side = (e: 1 | -1) => ({ line: run(-FAR, e * w, FAR, e * w, { x: -a.y * e, y: a.x * e }), wall: false });
  return {
    inside: (p, r = 0) => { const dx = p.x - n.x, dy = p.y - n.y; return Math.abs(dx * a.x + dy * a.y) < FAR + r && Math.abs(dy * a.x - dx * a.y) < w + r ? z : null; },
    ring: [end(1), end(-1), side(1), side(-1)], slab: { left: [at(-FAR, w), at(FAR, w)], right: [at(-FAR, -w), at(FAR, -w)], z: [z, z] },
  };
}

function raisedOf(w: World, n: RailNode): Raised {
  let c = caches.get(w.city);
  if (!c) { c = new Map(); caches.set(w.city, c); }
  const old = c.get(n.id);
  if (old) return old;
  const { city } = w, regions = [under(n), ...linesOf(city, n).map(along)], box = bbox(regions.flatMap((r) => [...r.slab.left, ...r.slab.right]));
  const walls: SceneDeck['walls'] = [], parapets: SceneDeck['parapets'] = [];
  const reach = (r: GEdge): number => (r.cls === 'footpath' ? r.width / 2 : w.reach(r)) + BESIDE;
  /** Whether a street or a path goes under at p. */
  const open = (p: Vec2, z: number, but?: GEdge): boolean => z - uncut(city, p) > ROOM && [...w.roads.query(around(p, 20))].some((r) => r !== but && !r.within && nearLine(r.pts, p, reach(r)));
  const trace = <T extends { p: Vec2 }>(list: T[], keep: (q: T) => boolean, between: (a: T, b: T, t: number) => T, add: (run: T[]) => void): void => {
    let run: T[] = [], was = false;
    const end = (): void => { if (run.length > 1) add(run); run = []; };
    list.forEach((q, i) => {
      const ok = keep(q);
      if (i && ok !== was) {
        let good = ok ? 1 : 0, bad = ok ? 0 : 1;
        for (let k = 0; k < 6; k++) { const m = (good + bad) / 2; if (keep(between(list[i - 1], q, m))) good = m; else bad = m; }
        run.push(between(list[i - 1], q, good));
        if (!ok) end();
      }
      if (ok) run.push(q);
      was = ok;
    });
    end();
  };
  type Edge = { p: Vec2; out: Vec2; z: number };
  const mix = (a: Edge, b: Edge, t: number): Edge => ({ p: { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t }, out: a.out, z: a.z + (b.z - a.z) * t });
  const wall = (run: { p: Vec2; z: number }[]): void => { walls.push({ pts: run.map((q) => q.p), foot: run.map((q) => uncut(city, q.p) - SUNK), top: run.map((q) => q.z - DECK) }); };
  for (const [i, r] of regions.entries()) for (const { line, wall: rail } of r.ring) {
    // where one runs into another there is nothing between them
    const free = (q: Edge): boolean => regions.every((o, j) => j === i || o.inside(q.p, j ? -0.05 : 0.05) === null);
    const fine = line.flatMap((q, k) => { if (!k) return [q]; const parts = Math.max(1, Math.ceil(dist(line[k - 1].p, q.p) / FINE)); return Array.from({ length: parts }, (_, m) => mix(line[k - 1], q, (m + 1) / parts)); });
    trace(fine, (q) => q.z - DECK > uncut(city, q.p) && free(q) && !open(q.p, q.z), mix, wall);
    if (rail) trace(fine, (q) => regions.every((o, j) => j === i || o.inside(q.p, i ? -0.05 : 0.3) === null), mix, (run) => { parapets.push({ pts: run.map((q) => q.p), out: run.map((q) => q.out), z: run.map((q) => q.z) }); });
  }
  // beside each street and path that goes under
  for (const r of [...w.roads.query(box)].sort((a, b) => a.id - b.id)) {
    if (r.within || r.a === r.b) continue;
    const len = polylineLength(r.pts), steps = Math.max(1, Math.ceil(len / FINE));
    for (const k of [1, -1]) {
      const line = Array.from({ length: steps + 1 }, (_, i) => { const { pt, dir } = pointAtChainage(r.pts, (len * i) / steps), o = k * reach(r), p = { x: pt.x - dir.y * o, y: pt.y + dir.x * o }; return { p, z: Math.min(...regions.map((g) => g.inside(p) ?? Infinity)) }; });
      trace(line, (q) => q.z < Infinity && q.z - uncut(city, q.p) > ROOM && !open(q.p, q.z, r), (a, b, t) => { const p = { x: a.p.x + (b.p.x - a.p.x) * t, y: a.p.y + (b.p.y - a.p.y) * t }; return { p, z: Math.min(...regions.map((g) => g.inside(p) ?? Infinity)) }; }, wall);
    }
  }
  const names = overNames(w, n, box, regions.flatMap((r) => r.ring), (p) => { for (const r of regions) { const z = r.inside(p, 0.05); if (z !== null) return z; } return null; });
  const out: Raised = { regions, box, deck: { box, slabs: regions.map((r) => r.slab), walls, parapets, names } };
  c.set(n.id, out);
  return out;
}

const upIn = (city: City): RailNode[] => city.rail.nodes.filter((n) => n.hall?.up);
/** The decks that come within r of p. */
export function decksBy(w: World, p: Vec2, r: number): SceneDeck[] {
  return upIn(w.city).map((n) => raisedOf(w, n)).filter(({ box: b }) => p.x > b.minX - r && p.x < b.maxX + r && p.y > b.minY - r && p.y < b.maxY + r).map((x) => x.deck);
}
/** The height of the underside of the deck over p, or within r of it; null under the open sky. */
export function overhead(w: World, p: Vec2, r = 0): number | null {
  for (const n of upIn(w.city)) {
    const { box: b, regions } = raisedOf(w, n);
    if (p.x < b.minX - r || p.x > b.maxX + r || p.y < b.minY - r || p.y > b.maxY + r) continue;
    for (const g of regions) { const z = g.inside(p, r); if (z !== null) return z - DECK; }
  }
  return null;
}
