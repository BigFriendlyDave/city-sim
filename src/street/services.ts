// Where every tram and train is at a moment. It follows from the city and the time (in seconds, from any start) alone.
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { City, RailNode, TransitRoute, TransitStop } from '../model/types';
import { across, crossoversOf } from './crossovers';
import type { Crossover } from './crossovers';
import { platformsOf, wayOf } from './platforms';
import { RAIL_TRACK, TRAM_TRACK, rounded, worldOf } from './scene';

/**
 * What runs: so many sections of a length, end to end, `side` to the left of the line's middle; it waits this long at
 * most (m, s).
 */
export const KIND = {
  tram: { sections: 3, length: 7, side: TRAM_TRACK, wait: 15 },
  rail: { sections: 3, length: 17, side: RAIL_TRACK, wait: 25 },
} as const;
export type Kind = keyof typeof KIND;
const halfOf = (k: Kind): number => (KIND[k].sections * KIND[k].length) / 2;
/** A tram stands with its front this far short of the junction that the stop is at (m). */
const SHORT = 2;
/** How fast it gathers speed and brakes (m/s2). */
const PULL = 1;
/** It takes this long to come into being at one end of its route, and to go at the other (s). */
const FADE = 2;
/** Trams of two routes keep this clear of each other where they share a street or cross (m), if they can. */
const CLEAR = 30;
/** The railway has a track each way. Trains the same way, or whose lines cross, keep their middles this far apart (m), looked at every LOOK (s). */
const APART = 130, LOOK = 3;
/** A train's top speed (m/s). Two that meet at it cannot pass each other unseen between two LOOKs: TOP * LOOK < APART. */
const TOP = 22;
/** Each line has a train this often each way; if some would meet, all run this much less often, and so on up to SELDOM (s). */
const OFTEN = 450, LESS = 150, SELDOM = 3600;
/** Trains go opposite ways, or the same way, if the cosine between them is beyond this: those have a track each. */
const ALIKE = 0.8;
/** Lines that end side by side at a station have tracks of their own this far from it (m). */
const BESIDE = 300;
/** Where a branch crosses the oncoming track: tracks nearer than this touch (m), within this of a junction; looked for so often. */
const TOUCH = 3.1, JUNCTION = 300, FINE = 3;
/** So many moves are tried before a timetable is given up; one with trains that turn round is begun afresh so many times. */
const STEPS = 800, AFRESH = 4;
/** A train that turns round stands this long at the least, and none leaves on its pair of tracks this shortly before it comes in (s). */
const STAND = 51, BEFORE = 42;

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
}
/** How far to the left of the line's middle a tram or train is, `s` along (m). */
export function besideAt(v: Service, s: number): number {
  let k = 1;
  if (v.begins?.over) k *= -across((s - v.begins.a) / (v.begins.b - v.begins.a));
  if (v.ends?.over) k *= across((s - v.ends.a) / (v.ends.b - v.ends.a));
  return KIND[v.kind].side * k;
}
/** A tram or train: its middle is `s` along its line; `there` is 1, or less while it comes into being or goes. */
export interface Running { service: Service; id: string; s: number; there: number }

const caches = new WeakMap<City, Service[]>(), railways = new WeakMap<City, Service[]>();

/** The point `s` along a line, which way it goes there (a unit vector), and on which of its pieces that is. */
export function placeOn(v: { pts: Vec2[]; along: number[] }, s: number): { at: Vec2; dir: Vec2; piece: number } {
  let lo = 0, hi = v.pts.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (v.along[m] <= s) lo = m; else hi = m - 1; }
  const a = v.pts[lo], b = v.pts[lo + 1], l = v.along[lo + 1] - v.along[lo] || 1, dir = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, t = s - v.along[lo];
  return { at: { x: a.x + dir.x * t, y: a.y + dir.y * t }, dir, piece: lo };
}

/** The time a train takes over `d` metres (s): away at PULL, on at TOP, and to a stop at PULL. */
const rideOf = (d: number): number => (d > (TOP * TOP) / PULL ? d / TOP + TOP / PULL : 2 * Math.sqrt(d / PULL));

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

/** Where along its line a train's middle stands at a station: half way along the platform on its side, if that is on its line. */
function besidePlatform(city: City, stop: TransitStop, pts: Vec2[], along: number[], node: number): number {
  let best = along[node];
  for (const f of stop.railNode === undefined ? [] : platformsOf(worldOf(city), stop.railNode)) {
    const mid = f.pts[Math.floor(f.pts.length / 2)], way = wayOf(f);
    let near = 1;
    for (let i = 1; i < pts.length; i++) {
      if (along[i] < along[node] - 120 || along[i - 1] > along[node] + 120) continue;
      const a = pts[i - 1], b = pts[i], pr = projectToPolyline([a, b], mid);
      if (pr.dist < near && (b.x - a.x) * way.x + (b.y - a.y) * way.y > 0) { near = pr.dist; best = along[i - 1] + pr.s; }
    }
  }
  return best;
}

/** The stations whose lines all end there, and have been laid out so. */
const hallsOf = (city: City): Map<number, RailNode> => new Map(city.rail.nodes.flatMap((n) => (n.hall ? [[n.id, n]] : [])));

/** A stretch of track by its ends, to the millimetre or so: edges that meet can differ in the last digit. */
const name = (a: Vec2, b: Vec2): string => [a.x, a.y, b.x, b.y].map((n) => Math.round(n * 500)).join();
const pieces = new WeakMap<City, Map<string, NonNullable<Service['track']>[number]>>();
function piecesOf(city: City, pts: Vec2[]): NonNullable<Service['track']> {
  let all = pieces.get(city);
  if (!all) { all = allPieces(city); pieces.set(city, all); }
  return pts.slice(1).map((p, i) => all.get(name(pts[i], p)) ?? null);
}
function allPieces(city: City): Map<string, NonNullable<Service['track']>[number]> {
  const all = new Map<string, NonNullable<Service['track']>[number]>();
  for (const e of city.rail.edges) {
    let s = 0;
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i], to = s + dist(a, b);
      // a shared stretch is open if any edge along it is
      if (!all.get(name(a, b))) { all.set(name(a, b), e.tunnel ? null : { edge: e.id, from: s, back: false }); all.set(name(b, a), e.tunnel ? null : { edge: e.id, from: to, back: true }); }
      s = to;
    }
  }
  return all;
}

function serviceOf(city: City, r: TransitRoute, way: 1 | -1): Service {
  const kind: Kind = r.mode === 'rail' ? 'rail' : 'tram', HALF = halfOf(kind);
  const pts = kind === 'tram' ? rounded(r.track) : r.track.filter((p, i) => !i || dist(p, r.track[i - 1]) > 1e-6);
  const ids = [...r.stopIds], minutes = [...r.minutes];
  if (way < 0) { pts.reverse(); ids.reverse(); minutes.reverse(); }
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + dist(pts[i - 1], pts[i]));
  const total = along[along.length - 1], places = new Map(city.transit!.stops.map((s) => [s.id, s])), halls = hallsOf(city);
  const stops: Service['stops'] = [];
  let i = 0;
  ids.forEach((id, k) => {
    // the first place from here on where the line comes to the stop: it may pass the same junction again later
    const stop = places.get(id)!, at = halls.get(stop.railNode ?? -1) ?? stop.at;
    let best = i;
    for (let j = i; j < pts.length; j++) {
      if (dist(pts[j], at) < dist(pts[best], at) - 1e-6) best = j;
      else if (dist(pts[best], at) < 12 && along[j] - along[best] > 40) break;
    }
    i = best;
    const beside = kind === 'rail' ? besidePlatform(city, places.get(id)!, pts, along, best) : along[best] - SHORT - HALF;
    const s = Math.max(HALF, Math.min(total - HALF, beside)), ride = k ? minutes[k - 1] * 60 : 0;
    const wait = Math.min(KIND[kind].wait, k ? ride / 4 : KIND[kind].wait);
    const stand = Math.max(s, k ? stops[k - 1].s : 0), far = k ? stand - stops[k - 1].s : 0;
    // a tram keeps to the journeys' times; a train, whose stations can be close, takes the time that its speed needs
    const from = !k ? 0 : kind === 'tram' ? stops[k - 1].from + ride : stops[k - 1].till + rideOf(far);
    stops.push({ s: stand, from, till: from + (kind === 'tram' ? wait : KIND.rail.wait) });
  });
  return { id: `${r.id}${way > 0 ? '>' : '<'}`, kind, route: r, way, to: places.get(ids[ids.length - 1])!.name, pts, along, stops, every: r.headway * 60, phase: 0, track: kind === 'rail' ? piecesOf(city, pts) : null };
}

/** How long after it sets off a tram or train is gone, or has become another (s). */
const lifeOf = (v: Service): number => v.ends?.till ?? v.stops[v.stops.length - 1].till;

/** The one that left `age` seconds ago. */
function at(v: Service, age: number, n = 0): Running {
  const end = lifeOf(v);
  let k = 0;
  while (k + 1 < v.stops.length && age >= v.stops[k + 1].from) k++;
  const here = v.stops[k], next = v.stops[k + 1];
  const s = !next || age <= here.till ? here.s : here.s + ridden(next.s - here.s, next.from - here.till, age - here.till);
  return { service: v, id: `${v.id}${n}`, s, there: Math.max(0, Math.min(1, v.begins ? 1 : age / FADE, v.ends ? 1 : (end - age) / FADE)) };
}

/** What runs on one service at a time. */
export function runningOn(v: Service, t: number): Running[] {
  const out: Running[] = [], end = lifeOf(v);
  // number n leaves at phase + n * every
  for (let n = Math.floor((t - v.phase) / v.every); ; n--) {
    const age = t - v.phase - n * v.every;
    if (age > end || (v.ends && age === end)) break;
    out.push(at(v, age, n));
  }
  return out;
}

/** Where a tram's or a train's middle is: on its own side of the line, unless it has crossed over. */
export const middle = (r: Running): { at: Vec2; dir: Vec2 } => {
  const { at, dir } = placeOn(r.service, r.s);
  const side = besideAt(r.service, r.s);
  return { at: { x: at.x + dir.y * side, y: at.y - dir.x * side }, dir };
};

/** Every tram service, timed so that routes keep out of each other's way. */
export function tramServices(city: City): Service[] {
  let out = caches.get(city);
  if (out) return out;
  if (!city.transit) return []; // it comes a little after the city does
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

/** A service's course in the open: per LOOK from its start where it is and which way it goes, and how far along. Near a station where its line ends beside others it has tracks of its `own`. */
interface Course { at: ({ at: Vec2; dir: Vec2; own: string } | null)[]; s: number[] }

/** Whether two services would have trains too close, by how much later the first leaves than the second (in LOOKs, below `n`). */
function clashes(a: Course, b: Course, cross: readonly [number, number][], n: number): Uint8Array {
  const out = new Uint8Array(n), mark = (k: number): void => { out[((k % n) + n) % n] = 1; };
  // the second's places by squares, so that each is held against its neighbours only
  const squares = new Map<number, number[]>(), square = (x: number, y: number): number => Math.floor(x / APART) * 4096 + Math.floor(y / APART);
  b.at.forEach((p, k) => { if (p) { const q = square(p.at.x, p.at.y), l = squares.get(q); if (l) l.push(k); else squares.set(q, [k]); } });
  a.at.forEach((p, k) => {
    if (p) for (const dx of [-APART, 0, APART]) for (const dy of [-APART, 0, APART]) for (const j of squares.get(square(p.at.x + dx, p.at.y + dy)) ?? []) {
      const q = b.at[j]!;
      if (p.own && q.own && p.own !== q.own) continue; // side by side
      if (dist(p.at, q.at) < APART && p.dir.x * q.dir.x + p.dir.y * q.dir.y > -ALIKE) mark(j - k);
    }
  });
  // where one crosses the other's track, only one of them at a time
  const half = halfOf('rail') + FINE;
  const over = (s: number[], x: number): [number, number] => {
    let from = 0, to = s.length - 1;
    while (from + 1 < s.length && s[from + 1] < x - half) from++;
    while (to > 0 && s[to - 1] > x + half) to--;
    return [from, to];
  };
  for (const [x, y] of cross) {
    const [a0, a1] = over(a.s, x), [b0, b1] = over(b.s, y);
    for (let k = b0 - a1; k <= b1 - a0; k++) mark(k);
  }
  return out;
}

/** Where trains of two services that go opposite ways would touch: how far along each, in pairs, by the services' places in the list. */
function crossingsOf(city: City, all: Service[]): Map<string, [number, number][]> {
  const degree = new Map<number, number>();
  for (const e of city.rail.edges) for (const id of [e.a, e.b]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const out = new Map<string, [number, number][]>(), cells = new Map<string, { i: number; s: number; at: Vec2; dir: Vec2 }[]>();
  const junctions = city.rail.nodes.filter((n) => (degree.get(n.id) ?? 0) > 2), cell = (x: number, y: number): string => `${Math.floor(x / TOUCH)},${Math.floor(y / TOUCH)}`;
  all.forEach((v, i) => {
    const seen = new Set<number>();
    for (const n of junctions) {
      const pr = projectToPolyline(v.pts, n);
      if (pr.dist > JUNCTION) continue;
      for (let k = Math.max(0, Math.ceil((pr.s - JUNCTION) / FINE)); k * FINE <= Math.min(v.along[v.along.length - 1], pr.s + JUNCTION); k++) {
        if (seen.has(k)) continue;
        seen.add(k);
        const s = k * FINE, p = placeOn(v, s);
        if (!v.track![p.piece]) continue;
        const { side } = KIND.rail, at = { x: p.at.x + p.dir.y * side, y: p.at.y - p.dir.x * side };
        for (const dx of [-TOUCH, 0, TOUCH]) for (const dy of [-TOUCH, 0, TOUCH]) for (const o of cells.get(cell(at.x + dx, at.y + dy)) ?? []) {
          if (o.i === i || dist(o.at, at) >= TOUCH || o.dir.x * p.dir.x + o.dir.y * p.dir.y > -ALIKE) continue;
          for (const [key, pair] of [[`${i}|${o.i}`, [s, o.s]], [`${o.i}|${i}`, [o.s, s]]] as [string, [number, number]][]) { const l = out.get(key); if (l) l.push(pair); else out.set(key, [pair]); }
        }
        const c = cell(at.x, at.y), l = cells.get(c), mine = { i, s, at, dir: p.dir };
        if (l) l.push(mine); else cells.set(c, [mine]);
      }
    }
  });
  return out;
}

/** When each of the services leaves, by what clashes with what, so that nothing does; null if it is not found. */
function settle(pair: (Uint8Array | null)[][], n: number, rng: ReturnType<typeof makeRng>): number[] | null {
  const phases = pair.map(() => rng.int(0, n - 1));
  const meets = (i: number, k: number): number => pair[i].reduce((m, c, j) => m + (c ? c[(((k - phases[j]) % n) + n) % n] : 0), 0);
  // one that meets another moves to when it meets the fewest, over and over
  for (let step = 0; step < STEPS; step++) {
    const bad = pair.map((_, i) => i).filter((i) => meets(i, phases[i]) > 0);
    if (!bad.length) return phases;
    const i = bad[rng.int(0, bad.length - 1)];
    let least = Infinity, times: number[] = [];
    for (let k = 0; k < n; k++) { const m = meets(i, k); if (m < least) { least = m; times = [k]; } else if (m === least) times.push(k); }
    phases[i] = times[rng.int(0, times.length - 1)];
  }
  return null;
}

/** A pair of tracks that trains turn round on, and the services that end and start there, by their places in the list. */
interface End { x: Crossover; comes: number[]; goes: number[] }
function endsOf(all: Service[], over: Crossover[]): End[] {
  return over.flatMap((x) => {
    const on = (v: Service, first: boolean): boolean => (first === v.way > 0 ? v.route.stopIds[0] : v.route.stopIds[v.route.stopIds.length - 1]) === `r${x.node}` && v.track![first ? 0 : v.track!.length - 1]?.edge === x.edge;
    const places = all.map((_, i) => i), comes = places.filter((i) => on(all[i], false)), goes = places.filter((i) => on(all[i], true));
    return comes.length && comes.length === goes.length ? [{ x, comes, goes }] : [];
  });
}

/** Which train leaves as which, and from which track, for a timetable: what to note on each service; null if there is not room for them all. */
function turnsOf(all: Service[], phases: number[], every: number, { x, comes, goes }: End): (() => void)[] | null {
  const period = every * LOOK, wrap = (t: number): number => ((t % period) + period) % period;
  const events = [...comes.map((i) => ({ i, in: true, t: wrap(phases[i] * LOOK + all[i].stops[all[i].stops.length - 1].from) })), ...goes.map((i) => ({ i, in: false, t: wrap(phases[i] * LOOK + all[i].stops[0].till) }))].sort((a, b) => a.t - b.t || a.i - b.i);
  // begin when there are the fewest: none
  let count = 0, least = 0, start = 0;
  events.forEach((e, k) => { count += e.in ? 1 : -1; if (count < least) { least = count; start = k + 1; } });
  const out: (() => void)[] = [], here: { i: number; over: boolean }[] = [];
  for (let k = 0; k < events.length; k++) {
    const e = events[(start + k) % events.length], v = all[e.i], total = v.along[v.along.length - 1];
    if (e.in) {
      if (here.length > 1) return null;
      here.push({ i: e.i, over: here.some((h) => !h.over) });
      continue;
    }
    const first = here.shift()!, w = all[first.i], long = w.along[w.along.length - 1], last = w.stops[w.stops.length - 1], from = v.stops[0];
    // both stand at the platform on that track
    const place = first.over ? from.s : long - last.s;
    out.push(() => {
      w.ends = { over: first.over, a: long - x.to, b: long - x.from, till: last.from + wrap(phases[e.i] * LOOK - phases[first.i] * LOOK - last.from) };
      v.begins = { over: !first.over, a: x.from, b: x.to };
      last.s = long - place;
      from.s = Math.min(place, total);
    });
  }
  return out;
}

/**
 * Every train service, timed so that no two trains touch: both ways on every line, as often as that allows. If they cannot
 * all be fitted in, as many as can be.
 */
export function trainServices(city: City): Service[] {
  let out = railways.get(city);
  if (out) return out;
  if (!city.transit) return [];
  out = [];
  railways.set(city, out);
  const routes = (city.transit?.routes ?? []).filter((r) => r.mode === 'rail' && r.stopIds.length >= 2);
  const made = routes.flatMap((r) => [serviceOf(city, r, 1), serviceOf(city, r, -1)]).filter((v) => v.track!.some((t) => t !== null));
  if (!made.length) return out;
  /** Each one's places in the open from its start on, one every LOOK. */
  const halls = [...hallsOf(city).values()];
  /** The pair of tracks that it is on near a station where they are side by side. */
  const ownAt = (p: ReturnType<typeof placeOn>, v: Service): string => {
    const edge = v.track![p.piece]?.edge, n = halls.find((h) => h.hall!.lanes.some((l) => l.edge === edge));
    return n && dist(n, p.at) < BESIDE ? `${edge}` : '';
  };
  const paths = made.map((v): Course => {
    const path: Course = { at: [], s: [] }, end = v.stops[v.stops.length - 1].till;
    for (let t = 0; t <= end; t += LOOK) { const { s } = at(v, t), p = placeOn(v, s); path.s.push(s); path.at.push(v.track![p.piece] ? { ...p, own: ownAt(p, v) } : null); }
    return path;
  });
  const cross = crossingsOf(city, made), rng = makeRng(deriveSeed(city.seed, 'trains'));
  let best: (number | null)[] = [], every = OFTEN / LOOK;
  // with trains that turn round, wherever that can be done; else at the big stations alone
  const over = crossoversOf(worldOf(city)), turning = makeRng(deriveSeed(city.seed, 'turning'));
  for (const some of [over, over.filter((x) => x.hall)]) {
    const ends = endsOf(made, some), pairs = made.map((_, i) => made.map((_, j) => (i === j ? null : clashes(paths[i], paths[j], cross.get(`${i}|${j}`) ?? [], every))));
    if (!ends.length) break;
    for (const { comes, goes } of ends) for (const a of comes) for (const d of goes) {
      // none leaves shortly before another comes in, nor before that one has stood a while
      const gap = Math.round((made[a].stops[made[a].stops.length - 1].from - made[d].stops[0].till) / LOOK);
      for (let w = -Math.floor(BEFORE / LOOK); w * LOOK < STAND; w++) { const k = gap + w; pairs[d][a]![((k % every) + every) % every] = 1; pairs[a][d]![((-k % every) + every) % every] = 1; }
    }
    for (let k = 0; k < AFRESH && !best.length; k++) {
      const phases = settle(pairs, every, turning), plans = phases && ends.map((e) => turnsOf(made, phases, every, e));
      if (!phases || !plans!.every((p) => p)) continue;
      best = phases;
      for (const p of plans!) for (const t of p!) t();
    }
    if (best.length) break;
  }
  for (; !best.length && every <= SELDOM / LOOK; every += LESS / LOOK) {
    const n = every, pair = made.map((_, i) => made.map((_, j) => (i === j ? null : clashes(paths[i], paths[j], cross.get(`${i}|${j}`) ?? [], n))));
    if (pair.some((l) => l.some((c) => c !== null && c.every((x) => x === 1)))) continue; // these two meet whatever they do
    best = settle(pair, n, rng) ?? [];
    if (best.length) break;
  }
  if (!best.length) {
    // even so they would meet: each in turn, where it can be
    every = SELDOM / LOOK;
    made.forEach((_, i) => {
      const c = best.map((_, j) => clashes(paths[i], paths[j], cross.get(`${i}|${j}`) ?? [], every));
      let k = 0;
      while (k < every && best.some((q, j) => q !== null && c[j][(((k - q) % every) + every) % every])) k++;
      best.push(k < every ? k : null);
    });
  }
  made.forEach((v, i) => { const q = best[i]; if (q !== null) { v.every = every * LOOK; v.phase = q * LOOK; out!.push(v); } });
  return out;
}
