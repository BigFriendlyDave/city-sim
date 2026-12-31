// The clocks on posts in the shopping streets: one to each parade and high street, and one on every street of the centre.
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, GEdge } from '../model/types';
import { furnitureOf, slimFits } from './furniture';
import type { World } from './greenery';
import { spansOf, stopPostOf } from './poles';

/** A clock with a face each way along its street (`facing`), `off` to the left of the road's middle (m). */
export interface PlacedClock { edge: number; at: Vec2; facing: Vec2; off: number }
/** The post stands so far in from the kerb, and keeps so far from the other things there and from a stop (m). */
const IN = 0.55, CLEAR = 1.5, FROM_STOP = 9;
/** Tried so far from the middle of the shops (m), nearest first. */
const TRIES = Array.from({ length: 41 }, (_, k) => (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 2);

/** `transit`: what they keep clear of, which comes a little after the city does. */
interface Cache { transit: City['transit']; wanted: Map<number, number[]> /* by road, how far along it */; placed: Map<number, PlacedClock[]> }
const caches = new WeakMap<City, Cache>();
/** A road has to be this long to have one (m). */
const LONG = 24;

/** On which roads there are to be clocks: the one nearest to the middle of the shops of each street that has one. */
function wantedIn(city: City): Cache['wanted'] {
  const out: Cache['wanted'] = new Map(), roads = new Map<string, GEdge[]>(), shops = new Map<string, Vec2[]>();
  const add = <K, V>(m: Map<K, V[]>, k: K, v: V): void => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  const streets = new Set(city.shopping.flatMap((a) => (a.kind === 'hub' ? a.streetIds : a.streetIds.slice(0, 1))));
  for (const e of city.roads.edges) if (e.streetId !== undefined && streets.has(e.streetId) && !e.bridge && !e.within && (e.cls === 'local' || e.cls === 'main')) add(roads, e.streetId, e);
  for (const p of city.plots) if (streets.has(p.streetId) && (p.type === 'shop' || p.type === 'shop_with_flats' || p.type === 'shopping_centre')) add(shops, p.streetId, p.footprint[0]);
  for (const street of streets) {
    const of = shops.get(street);
    if (!of) continue;
    const mid = { x: of.reduce((s, p) => s + p.x, 0) / of.length, y: of.reduce((s, p) => s + p.y, 0) / of.length };
    const near = (roads.get(street) ?? []).filter((e) => polylineLength(e.pts) >= LONG).map((e) => ({ e, ...projectToPolyline(e.pts, mid) })).sort((a, b) => a.dist - b.dist || a.e.id - b.e.id)[0];
    if (near) add(out, near.e.id, near.s);
  }
  return out;
}

/** The clocks along a road. They are found a place when first asked for. */
export function clocksOf(w: World, e: GEdge): PlacedClock[] {
  let c = caches.get(w.city);
  if (!c || c.transit !== w.city.transit) { c = { transit: w.city.transit, wanted: c?.wanted ?? wantedIn(w.city), placed: new Map() }; caches.set(w.city, c); }
  const wanted = c.wanted.get(e.id);
  if (!wanted) return [];
  let out = c.placed.get(e.id);
  if (!out) { out = wanted.flatMap((s) => place(w, e, s) ?? []); c.placed.set(e.id, out); }
  return out;
}

function place(w: World, e: GEdge, s0: number): PlacedClock | null {
  const total = polylineLength(e.pts), { lamps, bins } = furnitureOf(w, e), poles = spansOf(w, e).flatMap((x) => x.poles);
  const stops = (w.city.transit?.stops ?? []).filter((x) => projectToPolyline(e.pts, x.at).dist < 40), posts = stops.flatMap((x) => stopPostOf(w, x) ?? []);
  for (const t of TRIES) for (const side of [1, -1]) {
    const s = s0 + t;
    if (s < 5 || s > total - 5) continue;
    const { pt, dir } = pointAtChainage(e.pts, s), off = side * (e.width / 2 + IN), at = { x: pt.x - dir.y * off, y: pt.y + dir.x * off };
    if ([...lamps, ...bins, ...poles, ...posts].some((o) => dist(o.at, at) < CLEAR) || stops.some((o) => dist(o.at, at) < FROM_STOP) || !slimFits(w, e, at)) continue;
    return { edge: e.id, at, facing: dir, off };
  }
  return null;
}
