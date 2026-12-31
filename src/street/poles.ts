// What holds the tram wires up, and the posts at stops and corners. Like the lamps, each belongs to its road or its
// junction, never to the viewpoint, and stands on the pavement clear of what is there already.
import { dist, pointAtChainage, polylineLength } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import type { City, GEdge } from '../model/types';
import { furnitureOf, slimFits, tramAlong } from './furniture';
import type { World } from './greenery';

/** The middle of the road at a pair of poles, the way to its left, and the poles: one on each side, or on one side only. */
export interface PlacedSpan { mid: Vec2; left: Vec2; poles: { at: Vec2; off: number }[] }
/** A post on the pavement of road `e`, `off` to its left. */
export interface PlacedPost { e: GEdge; at: Vec2; off: number }

/** From one pair of poles to the next, how far in from the kerb they stand, and where else each may go along the road (m). */
const EVERY = 30, IN = 0.4, TRIES = [0, 1.5, -1.5, 3, -3, 5, -5];
/** No poles nearer than this to where the wires turn off (m). */
const END = 9;
/** Poles and posts keep this far from lamps, bins and each other (m). */
const APART = 1.2;
/** How far from the junction's middle a street's name and a stop may stand (m). */
const SIGN = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 17, 20], STOP = [9, 11, 13, 15, 8, 7, 6, 17, 20, 24];

/** `transit`: what it goes by, which comes a little after the city does. */
interface Cache { transit: City['transit']; spans: Map<number, PlacedSpan[]>; signs: Map<number, PlacedPost | null>; stops: Map<string, PlacedPost | null>; meet: Map<number, GEdge[]> }
const caches = new WeakMap<City, Cache>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

function cacheOf(city: City): Cache {
  let c = caches.get(city);
  if (!c || c.transit !== city.transit) {
    c = { transit: city.transit, spans: new Map(), signs: new Map(), stops: new Map(), meet: new Map() };
    for (const e of [...city.roads.edges].sort((a, b) => a.id - b.id)) for (const id of new Set([e.a, e.b])) { const l = c.meet.get(id); if (l) l.push(e); else c.meet.set(id, [e]); }
    caches.set(city, c);
  }
  return c;
}

const beside = (e: GEdge, s: number, off: number): { at: Vec2; pt: Vec2; left: Vec2 } => {
  const { pt, dir } = pointAtChainage(e.pts, s), left = { x: -dir.y, y: dir.x };
  return { at: { x: pt.x + left.x * off, y: pt.y + left.y * off }, pt, left };
};
/** Whether p is clear of the lamps, bins and benches of the roads about it. */
const clear = (w: World, p: Vec2): boolean => [...w.roads.query(around(p, 12))].every((o) => {
  const f = furnitureOf(w, o);
  return [...f.lamps, ...f.bins, ...f.benches].every((t) => dist(t.at, p) >= APART);
});

/** The poles along a road that trams run down. */
export function spansOf(w: World, e: GEdge): PlacedSpan[] {
  const c = cacheOf(w.city);
  let out = c.spans.get(e.id);
  if (out) return out;
  out = [];
  c.spans.set(e.id, out);
  const total = polylineLength(e.pts);
  if ((e.cls !== 'local' && e.cls !== 'main') || total < 2 * END) return out;
  const n = Math.max(1, Math.round(total / EVERY)), off = e.width / 2 + IN;
  for (let k = 0; k < n; k++) for (const t of TRIES) {
    const s = ((k + 0.5) * total) / n + t;
    if (s < END || s > total - END) continue;
    const { pt, left } = beside(e, s, 0);
    if (!tramAlong(w, pt)) continue;
    const poles = [off, -off].map((o) => ({ at: beside(e, s, o).at, off: o })).filter((p) => slimFits(w, e, p.at) && clear(w, p.at));
    // both sides if it can be had here; else a lone pole, once nowhere along here has room for two
    if (poles.length < 2 && t !== TRIES[TRIES.length - 1]) continue;
    if (poles.length) out.push({ mid: pt, left, poles });
    break;
  }
  return out;
}

function post(w: World, c: Cache, node: number, at: Vec2, tries: number[], inside: number, others: (p: Vec2) => boolean): PlacedPost | null {
  const roads = (c.meet.get(node) ?? []).filter((e) => !e.bridge && (e.cls === 'local' || e.cls === 'main' || e.cls === 'lane'));
  for (const t of tries) for (const e of roads) {
    const total = polylineLength(e.pts);
    if (t > total - 1) continue;
    const s = dist(e.pts[0], at) < 0.01 ? t : total - t;
    for (const side of [1, -1]) {
      const off = side * (e.width / 2 + inside), p = beside(e, s, off).at;
      if (slimFits(w, e, p) && clear(w, p) && others(p) && roads.every((o) => spansOf(w, o).every((x) => x.poles.every((q) => dist(q.at, p) >= APART)))) return { e, at: p, off };
    }
  }
  return null;
}

/** Where the post with the street names stands at a junction; null where no corner has room. */
export function signOf(w: World, node: number, at: Vec2): PlacedPost | null {
  const c = cacheOf(w.city);
  let p = c.signs.get(node);
  if (p === undefined) { p = post(w, c, node, at, SIGN, 0.45, () => true); c.signs.set(node, p); }
  return p;
}

/** Where a stop's post stands; stops are at junctions, or somewhere along a road. */
export function stopPostOf(w: World, stop: { id: string; at: Vec2 }): PlacedPost | null {
  const c = cacheOf(w.city);
  let p = c.stops.get(stop.id);
  if (p === undefined) {
    p = null;
    const near = [...w.roads.query(around(stop.at, 1))].sort((a, b) => a.id - b.id).find((e) => dist(e.pts[0], stop.at) < 0.5 || dist(e.pts[e.pts.length - 1], stop.at) < 0.5);
    if (near) {
      const node = dist(near.pts[0], stop.at) < 0.5 ? near.a : near.b, sign = signOf(w, node, stop.at);
      p = post(w, c, node, stop.at, STOP, 0.45, (q) => !sign || dist(sign.at, q) >= 2);
    }
    c.stops.set(stop.id, p);
  }
  return p;
}
