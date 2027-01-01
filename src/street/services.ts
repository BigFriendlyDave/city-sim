// Where every tram and train is at a moment. It follows from the city and the time (in seconds, from any start) alone.
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { City, RailNode, TransitRoute, TransitStop } from '../model/types';
import { crossoversOf } from './crossovers';
import type { Crossover } from './crossovers';
import { addChanges } from './empties';
import { islandOf } from './islands';
import { platformsOf, standOf } from './platforms';
import { KIND, at, middle, placeOn, rideOf, runningOn } from './running';
import type { Kind, Service } from './running';
import { rounded, worldOf } from './scene';

export { KIND, besideAt, middle, placeOn, runningOn } from './running';
export type { Kind, Running, Service } from './running';

const halfOf = (k: Kind): number => (KIND[k].sections * KIND[k].length) / 2;
/** A tram stands with its front this far short of the junction that the stop is at (m). */
const SHORT = 2;
/** Trams of two routes keep this clear of each other where they share a street or cross (m), if they can. */
const CLEAR = 30;
/** The railway has a track each way. Trains the same way, or whose lines cross, keep their middles this far apart (m), looked at every LOOK (s). */
const APART = 130, LOOK = 3;
/** Each line has a train this often each way; if some would meet, all run this much less often, and so on up to SELDOM (s). */
const OFTEN = 450, LESS = 150, SELDOM = 3600;
/** Trains go opposite ways, or the same way, if the cosine between them is beyond this: those have a track each. */
const ALIKE = 0.8;
/** Lines that end side by side at a station have tracks of their own this far from it (m). */
const BESIDE = 300;
/** Where a branch crosses the oncoming track: tracks nearer than this touch (m), within this of a junction; looked for so often. */
const TOUCH = 3.1, JUNCTION = 300, FINE = 3;
/** So many moves are tried before a timetable is given up; one with trains that turn round is begun afresh so many times. */
const STEPS = 800, AFRESH = 6;
/** A train that turns round stands this long at the least, and none leaves on its pair of tracks this shortly before it comes in (s). */
const STAND = 51, BEFORE = 42;
/** Where a depot is near it stands this long if that can be done, so that another can take its place (s). */
const CHANGE = 180;

const caches = new WeakMap<City, Service[]>(), railways = new WeakMap<City, Service[]>();

/** Where along its line a train's middle stands at a station: half way along the platform on its side, if that is on its line. */
function besidePlatform(city: City, stop: TransitStop, pts: Vec2[], along: number[], node: number): number {
  let best = along[node];
  for (const f of stop.railNode === undefined ? [] : platformsOf(worldOf(city), stop.railNode)) {
    const { mid, way } = standOf(f);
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
  const stops: Service['stops'] = [], islands: NonNullable<Service['islands']> = [];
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
    const node = stop.railNode === undefined ? undefined : city.rail.nodes.find((n) => n.id === stop.railNode), island = node && islandOf(worldOf(city), node);
    if (kind === 'rail' && island) islands.push({ at: along[best], full: island.full });
    const beside = kind === 'rail' ? besidePlatform(city, places.get(id)!, pts, along, best) : along[best] - SHORT - HALF;
    const s = Math.max(HALF, Math.min(total - HALF, beside)), ride = k ? minutes[k - 1] * 60 : 0;
    const wait = Math.min(KIND[kind].wait, k ? ride / 4 : KIND[kind].wait);
    const stand = Math.max(s, k ? stops[k - 1].s : 0), far = k ? stand - stops[k - 1].s : 0;
    // a tram keeps to the journeys' times; a train, whose stations can be close, takes the time that its speed needs
    const from = !k ? 0 : kind === 'tram' ? stops[k - 1].from + ride : stops[k - 1].till + rideOf(far);
    stops.push({ s: stand, from, till: from + (kind === 'tram' ? wait : KIND.rail.wait) });
  });
  return { id: `${r.id}${way > 0 ? '>' : '<'}`, kind, route: r, way, to: places.get(ids[ids.length - 1])!.name, pts, along, stops, every: r.headway * 60, phase: 0, track: kind === 'rail' ? piecesOf(city, pts) : null, ...(islands.length ? { islands } : {}) };
}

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
    return comes.length && comes.length === goes.length && comes.every((i) => goes.some((j) => all[i].route === all[j].route)) ? [{ x, comes, goes }] : [];
  });
}

/** Whether trains on this pair of tracks can go to a depot from there. */
const nearDepot = (city: City, all: Service[], { x, goes }: End): boolean =>
  (city.rail.nodes.find((n) => n.id === x.node)?.hall?.depots ?? []).some((d) => goes.some((i) => all[i].track!.some((t) => t?.edge === d.edge)));

/** From which of the two tracks each line's train leaves again, for a timetable: what to note on each service; null if there is not room for them all. */
function turnsOf(all: Service[], phases: number[], every: number, { x, comes, goes }: End): (() => void)[] | null {
  const period = every * LOOK, wrap = (t: number): number => ((t % period) + period) % period;
  const stays = comes.map((i) => {
    const w = all[i], j = goes.find((g) => all[g].route === w.route)!, from = wrap(phases[i] * LOOK + w.stops[w.stops.length - 1].from);
    return { w, v: all[j], from, long: wrap(phases[j] * LOOK + all[j].stops[0].till - from), next: phases[j] - phases[i] };
  });
  const meet = (a: typeof stays[number], b: typeof stays[number]): boolean => wrap(b.from - a.from) < a.long + BEFORE || wrap(a.from - b.from) < b.long + BEFORE;
  // each on its own track, as far as that can be
  let best: number | null = null, least = Infinity;
  for (let k = 0; k < 1 << stays.length; k++) {
    const over = stays.map((_, i) => (k >> i) & 1), many = over.reduce((a, b) => a + b, 0);
    if (many < least && stays.every((a, i) => stays.every((b, j) => j <= i || over[i] !== over[j] || !meet(a, b)))) { best = k; least = many; }
  }
  if (best === null) return null;
  return stays.map(({ w, v, next }, i) => () => {
    const over = !!((best! >> i) & 1), long = w.along[w.along.length - 1], last = w.stops[w.stops.length - 1], from = v.stops[0];
    // both stand at the platform on that track
    const place = over ? from.s : long - last.s;
    w.ends = { over, a: long - x.to, b: long - x.from, till: last.from + wrap(next * LOOK - last.from) };
    v.begins = { over: !over, a: x.from, b: x.to };
    last.s = long - place;
    from.s = Math.min(place, v.along[v.along.length - 1]);
  });
}

/** Every other of a service's trains, from that numbered `first` (0 or 1) on. */
function everyOther(v: Service, first: 0 | 1): Service {
  const { retires, ...rest } = v, k = retires ? retires.run - first : 0;
  return { ...rest, id: `${v.id}${first ? 'b' : 'a'}`, every: v.every * 2, phase: v.phase + first * v.every, stops: v.stops.map((s) => ({ ...s })), ...(v.begins ? { begins: { ...v.begins } } : {}), ...(v.ends ? { ends: { ...v.ends } } : {}), ...(retires && k % 2 === 0 ? { retires: { of: retires.of / 2, run: k / 2, at: retires.at } } : {}) };
}
/** At the end of a single line the trains go to the one platform and to the other in turn, where there is a way from each track to both. */
function inTurns(all: Service[], node: number): void {
  const ends = (v: Service, first: boolean): boolean => (first === v.way > 0 ? v.route.stopIds[0] : v.route.stopIds[v.route.stopIds.length - 1]) === `r${node}`;
  const routes = new Set(all.filter((v) => ends(v, false) || ends(v, true)).map((v) => v.route));
  if (routes.size !== 1) return;
  // a line with such an end at each end of it has been parted already
  for (const first of [false, true]) {
    const on = all.filter((v) => ends(v, first));
    if (on.length === 1 && !(on[0].retires && on[0].retires.of % 2)) all.splice(all.indexOf(on[0]), 1, everyOther(on[0], 0), everyOther(on[0], 1));
  }
  const comes = all.filter((v) => v.ends && ends(v, false)), goes = all.filter((v) => v.begins && ends(v, true));
  if (comes.length !== 2 || goes.length !== 2) return;
  // that which comes in as number n goes out again as number n + d, of them all
  const d = Math.round((comes[0].phase + comes[0].ends!.till - goes[0].phase) / (goes[0].every / 2));
  for (const k of [0, 1]) {
    comes[k].ends!.over = k === 1;
    goes[(((k + d) % 2) + 2) % 2].begins!.over = k === 0;
  }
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
  const base = made.map((_, i) => made.map((_, j) => (i === j ? null : clashes(paths[i], paths[j], cross.get(`${i}|${j}`) ?? [], every))));
  // with time to change trains where there is a depot, if that can be done too
  tries: for (const some of [over, over.filter((x) => x.hall)]) for (const change of [CHANGE, STAND]) {
    const ends = endsOf(made, some), pairs = base.map((l) => l.map((c) => c && c.slice()));
    if (!ends.length) break;
    for (const end of ends) for (const a of end.comes) for (const d of end.goes) {
      // none leaves shortly before another comes in, nor before that one has stood a while; and a line's own goes back out in time for the rest
      const gap = Math.round((made[a].stops[made[a].stops.length - 1].from - made[d].stops[0].till) / LOOK), own = made[a].route === made[d].route;
      const least = own && nearDepot(city, made, end) ? change : STAND, most = own && end.comes.length > 2 ? (2 * OFTEN) / end.comes.length - BEFORE : OFTEN - BEFORE;
      for (let w = 0; w < every; w++) if (w * LOOK < least || w * LOOK > most) { const k = gap + w; if (!own && w * LOOK >= STAND && w * LOOK < OFTEN - BEFORE) continue; pairs[d][a]![((k % every) + every) % every] = 1; pairs[a][d]![((-k % every) + every) % every] = 1; }
    }
    for (let k = 0; k < AFRESH; k++) {
      const phases = settle(pairs, every, turning), plans = phases && ends.map((e) => turnsOf(made, phases, every, e));
      if (!phases || !plans!.every((p) => p)) continue;
      best = phases;
      for (const p of plans!) for (const t of p!) t();
      break tries;
    }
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
  addChanges(city, out);
  for (const x of over) if (!x.hall) inTurns(out, x.node);
  return out;
}
