// How trams and trains run: one direction of a route, where each one on it is at a time, and which side of the line it is on.
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { TransitRoute } from '../model/types';
import { across } from './crossovers';
import { RAIL_TRACK } from './cuttings';
import { spreadAt } from './islands';
import { TRAM_TRACK } from './scene';

/**
 * What runs: so many sections of a length, end to end, `side` to the left of the line's middle; it waits this long at
 * most (m, s).
 */
export const KIND = {
  tram: { sections: 3, length: 7, side: TRAM_TRACK, wait: 15 },
  rail: { sections: 3, length: 17, side: RAIL_TRACK, wait: 25 },
} as const;
export type Kind = keyof typeof KIND;
/** How fast it gathers speed and brakes (m/s2). */
export const PULL = 1;
/** It takes this long to come into being at one end of its route, and to go at the other (s). */
const FADE = 2;
/** A train's top speed (m/s). Two that meet at it cannot pass each other unseen between two LOOKs: TOP * LOOK < APART. */
export const TOP = 22;

/** One direction of a route: its line, the way it goes, and the places and times of its stops from its start. */
export interface Service {
  id: string; kind: Kind; route: TransitRoute; way: 1 | -1; to: string;
  /** The street's middle, in this direction, and how far along it each point is. */
  pts: Vec2[]; along: number[];
  /** Per stop: where the tram's middle stands (m along), and when it comes and goes (s). */
  stops: { s: number; from: number; till: number }[];
  /** From one tram to the next, and when the first leaves (s). */
  every: number; phase: number;
  /** A railway's track, by its pieces: the edge each is of, how far along that it starts, and whether it goes against it; null in a tunnel. */
  track: ({ edge: number; from: number; back: boolean } | null)[] | null;
  /**
   * Where its trains turn round: it leaves with one that came in on another service, or its own stay (until so long after they
   * set off) to leave as another's. `over`: that one stands on the other track, and crosses between `a` and `b` metres along.
   */
  begins?: { over: boolean; a: number; b: number };
  ends?: { over: boolean; a: number; b: number; till: number };
  /** Of so many of its trains one, that numbered `run`, goes to a depot so long after it set off, and does not wait to go out again. */
  retires?: { of: number; run: number; at: number };
  /** An empty train to or from a depot: its line is the middle of its own track, on a railway edge so far along, or (`z`) at its own height. */
  empty?: { on: ({ edge: number; s: number } | null)[]; z: number[] };
  /** The islands at its ends, round which its tracks spread, and how far along it their nodes are. */
  islands?: { at: number; full: number }[];
}
/** How far from the line's middle its tracks are, `s` along (m). */
export const outAt = (v: Service, s: number): number => KIND[v.kind].side + Math.max(0, ...(v.islands ?? []).map((i) => spreadAt(i, Math.abs(s - i.at))));
/** How far to the left of the line's middle a tram or train is, `s` along (m). */
export function besideAt(v: Service, s: number): number {
  if (v.empty) return 0;
  let k = 1;
  if (v.begins?.over) k *= -across((s - v.begins.a) / (v.begins.b - v.begins.a));
  if (v.ends?.over) k *= across((s - v.ends.a) / (v.ends.b - v.ends.a));
  return k * outAt(v, s);
}
/** A tram or train: its middle is `s` along its line; `there` is 1, or less while it comes into being or goes. */
export interface Running { service: Service; id: string; s: number; there: number }

/** The point `s` along a line, which way it goes there (a unit vector), and on which of its pieces that is. */
export function placeOn(v: { pts: Vec2[]; along: number[] }, s: number): { at: Vec2; dir: Vec2; piece: number } {
  let lo = 0, hi = v.pts.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (v.along[m] <= s) lo = m; else hi = m - 1; }
  const a = v.pts[lo], b = v.pts[lo + 1], l = v.along[lo + 1] - v.along[lo] || 1, dir = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, t = s - v.along[lo];
  return { at: { x: a.x + dir.x * t, y: a.y + dir.y * t }, dir, piece: lo };
}

/** The time a train takes over `d` metres (s): away at PULL, on at TOP, and to a stop at PULL. */
export const rideOf = (d: number): number => (d > (TOP * TOP) / PULL ? d / TOP + TOP / PULL : 2 * Math.sqrt(d / PULL));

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

/** How long after it sets off a tram or train is gone, or has become another (s); that numbered `n`. */
const lifeOf = (v: Service, n: number): number => (v.retires && (((n - v.retires.run) % v.retires.of) + v.retires.of) % v.retires.of === 0 ? v.retires.at : v.ends?.till ?? v.stops[v.stops.length - 1].till);

/** The one that left `age` seconds ago. */
export function at(v: Service, age: number, n = 0): Running {
  const end = lifeOf(v, n);
  let k = 0;
  while (k + 1 < v.stops.length && age >= v.stops[k + 1].from) k++;
  const here = v.stops[k], next = v.stops[k + 1];
  const s = !next || age <= here.till ? here.s : here.s + ridden(next.s - here.s, next.from - here.till, age - here.till);
  return { service: v, id: `${v.id}${n}`, s, there: Math.max(0, Math.min(1, v.begins || v.empty ? 1 : age / FADE, v.ends || v.empty ? 1 : (end - age) / FADE)) };
}

/** What runs on one service at a time. */
export function runningOn(v: Service, t: number): Running[] {
  const out: Running[] = [], most = v.ends?.till ?? v.stops[v.stops.length - 1].till;
  // number n leaves at phase + n * every
  for (let n = Math.floor((t - v.phase) / v.every); ; n--) {
    const age = t - v.phase - n * v.every;
    if (age > most) break;
    const end = lifeOf(v, n);
    // the next stands in its place from that very moment, give or take a rounding
    if (v.ends || v.empty ? age < end - 1e-6 : age <= end) out.push(at(v, age, n));
  }
  return out;
}

/** Where a tram's or a train's middle is: on its own side of the line, unless it has crossed over. */
export const middle = (r: Running): { at: Vec2; dir: Vec2 } => {
  const { at, dir } = placeOn(r.service, r.s);
  const side = besideAt(r.service, r.s);
  return { at: { x: at.x + dir.y * side, y: at.y - dir.x * side }, dir };
};
