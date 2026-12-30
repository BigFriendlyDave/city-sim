// Where every tram is at a moment. It follows from the city and the time (in seconds, from any start) alone.
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, TransitRoute } from '../model/types';
import { TRAM_TRACK, rounded } from './scene';

/** A tram is this many sections of this length, end to end (m). */
export const SECTIONS = 3, SECTION = 7;
const HALF = (SECTIONS * SECTION) / 2;
/** It stands with its front this far short of the junction that the stop is at (m), for this long at most (s). */
const SHORT = 2, DWELL = 15;
/** How fast it gathers speed and brakes (m/s2). */
const PULL = 1;
/** It takes this long to come into being at one end of its route, and to go at the other (s). */
const FADE = 2;
/** Trams of two routes keep this clear of each other where they share a street or cross (m), if they can. */
const CLEAR = 30;

/** One direction of a route: its line, the way it goes, and the places and times of its stops from its start. */
export interface Service {
  id: string; route: TransitRoute; way: 1 | -1; to: string;
  /** The street's middle, in this direction, and how far along it each point is. */
  pts: Vec2[]; along: number[];
  /** Per stop: where the tram's middle stands (m along), and when it comes and goes (s). */
  stops: { s: number; from: number; till: number }[];
  /** From one tram to the next, and when the first leaves (s). */
  every: number; phase: number;
}
/** A tram: its middle is `s` along its line; `there` is 1, or less while it comes into being or goes. */
export interface Running { service: Service; id: string; s: number; there: number }

const caches = new WeakMap<City, Service[]>();

/** The point `s` along a line, and which way it goes there (a unit vector). */
export function placeOn(v: { pts: Vec2[]; along: number[] }, s: number): { at: Vec2; dir: Vec2 } {
  let lo = 0, hi = v.pts.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (v.along[m] <= s) lo = m; else hi = m - 1; }
  const a = v.pts[lo], b = v.pts[lo + 1], l = v.along[lo + 1] - v.along[lo] || 1, dir = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, t = s - v.along[lo];
  return { at: { x: a.x + dir.x * t, y: a.y + dir.y * t }, dir };
}

/** How far it has gone after `t` seconds of a ride of `d` metres in `T` seconds: away, along, and gently to a stop. */
function ridden(d: number, T: number, t: number): number {
  if (t <= 0) return 0;
  if (t >= T) return d;
  // the top speed that covers d in T; if it cannot be done at this pull, as hard a pull as it takes
  const pull = Math.max(PULL, (4 * d) / (T * T)), top = (pull * T - Math.sqrt(Math.max(0, pull * pull * T * T - 4 * pull * d))) / 2, up = top / pull;
  if (t < up) return (pull * t * t) / 2;
  if (t > T - up) return d - (pull * (T - t) * (T - t)) / 2;
  return (top * up) / 2 + top * (t - up);
}

function serviceOf(city: City, r: TransitRoute, way: 1 | -1): Service {
  const pts = rounded(r.track);
  const ids = [...r.stopIds], minutes = [...r.minutes];
  if (way < 0) { pts.reverse(); ids.reverse(); minutes.reverse(); }
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + dist(pts[i - 1], pts[i]));
  const total = along[along.length - 1], places = new Map(city.transit!.stops.map((s) => [s.id, s]));
  const stops: Service['stops'] = [];
  let i = 0;
  ids.forEach((id, k) => {
    // the first place from here on where the line comes to the stop: it may pass the same junction again later
    const at = places.get(id)!.at;
    let best = i;
    for (let j = i; j < pts.length; j++) {
      if (dist(pts[j], at) < dist(pts[best], at) - 1e-6) best = j;
      else if (dist(pts[best], at) < 12 && along[j] - along[best] > 40) break;
    }
    i = best;
    const s = Math.max(HALF, Math.min(total - HALF, along[best] - SHORT - HALF)), ride = k ? minutes[k - 1] * 60 : 0;
    const wait = Math.min(DWELL, k ? ride / 4 : DWELL);
    const from = k ? stops[k - 1].from + ride : 0;

    stops.push({ s: Math.max(s, k ? stops[k - 1].s : 0), from, till: from + wait });
  });
  return { id: `${r.id}${way > 0 ? '>' : '<'}`, route: r, way, to: places.get(ids[ids.length - 1])!.name, pts, along, stops, every: r.headway * 60, phase: 0 };
}

/** The trams of one service at a time. */
export function runningOn(v: Service, t: number): Running[] {
  const out: Running[] = [], end = v.stops[v.stops.length - 1].till;
  // number n leaves at phase + n * every
  for (let n = Math.floor((t - v.phase) / v.every); ; n--) {
    const age = t - v.phase - n * v.every;
    if (age > end) break;
    let k = 0;
    while (k + 1 < v.stops.length && age >= v.stops[k + 1].from) k++;
    const at = v.stops[k], next = v.stops[k + 1];
    const s = !next || age <= at.till ? at.s : at.s + ridden(next.s - at.s, next.from - at.till, age - at.till);
    out.push({ service: v, id: `${v.id}${n}`, s, there: Math.max(0, Math.min(1, age / FADE, (end - age) / FADE)) });
  }
  return out;
}

/** Where a tram's middle is: on its own side of the street. */
const middle = (r: Running): { at: Vec2; dir: Vec2 } => {
  const { at, dir } = placeOn(r.service, r.s);
  return { at: { x: at.x + dir.y * TRAM_TRACK, y: at.y - dir.x * TRAM_TRACK }, dir };
};

/** Every tram service, timed so that routes keep out of each other's way. */
export function tramServices(city: City): Service[] {
  let out = caches.get(city);
  if (out) return out;
  out = [];
  caches.set(city, out);
  const STEP = 4, TRIES = 24;
  for (const r of city.transit?.routes ?? []) {
    if (r.mode !== 'tram' || r.stopIds.length < 2) continue;
    for (const way of [1, -1] as const) {
      const v = serviceOf(city, r, way), earlier = out.filter((o) => o.route !== r);
      if (earlier.length) {
        const others = Array.from({ length: Math.ceil(v.every / STEP) }, (_, k) => earlier.flatMap((o) => runningOn(o, k * STEP)).map(middle));
        let best = -1, phase = 0;
        for (let n = 0; n < TRIES; n++) {
          v.phase = (n * v.every) / TRIES;
          let near = CLEAR;
          for (let k = 0; k < others.length && near > best; k++) for (const a of runningOn(v, k * STEP).map(middle)) for (const b of others[k]) {
            // passing on the other track is no matter
            if (a.dir.x * b.dir.x + a.dir.y * b.dir.y > -0.5) near = Math.min(near, dist(a.at, b.at));
          }
          if (near > best) { best = near; phase = v.phase; }
        }
        v.phase = phase;
      } else if (way < 0) v.phase = v.every / 2;
      out.push(v);
    }
  }
  return out;
}
