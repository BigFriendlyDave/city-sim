// Trains to and from the depots. About once an hour on each line that can reach one, a train that has come in to a big station goes
// empty to the depot, and another comes from there to go out in its place: where the timetable has room for both.
import { across } from './crossovers';
import { dist, pointAtChainage, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, Depot } from '../model/types';
import { RAIL_TRACK } from './cuttings';
import { YARD, berthAt, depotsOf } from './depots';
import { KIND, besideAt, middle, placeOn, runningOn } from './running';
import type { Running, Service } from './running';

/** An empty train goes this fast (m/s), and stands so long in the depot before it sets off (s). */
const SLOW = 11, READY = 6;
/** One change on each line in so many trains: an hour's worth. */
const HOURLY = 3600;
/** A train that has come in stands so long at the least before it goes to the depot, and one from there before its time (s). */
const EMPTYING = 27, EARLY = 12;
/** Times are tried this far apart (s). */
const HOP = 3;
/** Trains keep their sides this far apart, and an empty one this much more before and behind it (m). */
const APART = 3.2, ROOM = 20, PART = 3;
const HALF = (KIND.rail.sections * KIND.rail.length) / 2;

/** The changes at a depot: number q is of line q mod `lines`; the train goes in to berth q mod `berths`, and the one from berth q + 1 comes out. */
export interface Changes {
  depot: Depot; lines: { route: Service['route']; first: number /* when the first train sets off to the depot */; ride: number[] /* how long until it is in, per berth */; out: number[] /* how long after that the other sets off, or before it */ }[];
  berths: number; period: number; runs: Service[];
}

/** The middle of the track from the platform to a depot's berth, and back by the other track; how high it is, or on what. */
interface Way { pts: Vec2[]; empty: NonNullable<Service['empty']>; from: number; to: number }
function wayTo(city: City, v: Service, d: Depot, track: number, back: boolean): Way {
  const t = d.tracks[track], e = city.rail.edges.find((x) => x.id === d.edge)!, along = (p: Vec2): number => projectToPolyline(v.pts, p).s;
  const lead = along(t.pts[0]), ends = d.cross.map((s) => along(pointAtChainage(e.pts, s).pt)).sort((a, b) => a - b), stand = v.stops[0].s;
  // how far to the left of the line's middle, going out: from its platform to the track for its way, and to the depot's side
  const platform = besideAt(v, stand), own = back ? -RAIL_TRACK : RAIL_TRACK, side = -d.side * RAIL_TRACK, { a, b } = v.begins!;
  const ease = (s: number, x: number, y: number, p: number, q: number): number => p + ((q - p) * (1 - across((s - x) / (y - x)))) / 2;
  const off = (s: number): number => (s < ends[0] ? ease(s, a, b, platform, own) : ease(s, ends[0], ends[1], own, side));
  const pts: Vec2[] = [], on: Way['empty']['on'] = [], z: number[] = [];
  const steps = Math.ceil(lead / 3);
  for (let k = 0; k < steps; k++) {
    const s = (lead * k) / steps, { at, dir, piece } = placeOn(v, s), o = off(s), q = v.track![piece];
    pts.push({ x: at.x + dir.y * o, y: at.y - dir.x * o });
    on.push(q && { edge: q.edge, s: q.from + (q.back ? -1 : 1) * (s - v.along[piece]) });
    z.push(0);
  }
  t.pts.forEach((p, i) => { pts.push(p); on.push(null); z.push(t.z[i]); });
  const length = (list: Vec2[]): number => list.reduce((l, p, i) => l + (i ? dist(list[i - 1], p) : 0), 0), total = length(pts);
  const at = placeOn(v, stand), first = { x: at.at.x + at.dir.y * platform, y: at.at.y - at.dir.x * platform };
  const from = projectToPolyline(pts, first).s, to = total - YARD.end + berthAt(d, track);
  if (!back) return { pts, empty: { on, z }, from, to };
  return { pts: [...pts].reverse(), empty: { on: [...on].reverse(), z: [...z].reverse() }, from: total - to, to: total - from };
}

/** An empty train's run along a way, and how long it stands at the start and the end of it (s). */
function runOf(v: Service, id: string, w: Way, ready: number, stand: number): Service {
  const along = [0], d = w.to - w.from, T = d > SLOW * SLOW ? d / SLOW + SLOW : 2 * Math.sqrt(d);
  for (let i = 1; i < w.pts.length; i++) along.push(along[i - 1] + dist(w.pts[i - 1], w.pts[i]));
  return { id, kind: 'rail', route: v.route, way: v.way, to: 'Not in service', pts: w.pts, along, stops: [{ s: w.from, from: 0, till: ready }, { s: w.to, from: ready + T, till: ready + T + stand }], every: HOURLY, phase: 0, track: null, empty: w.empty };
}

const PARTS = Math.ceil((2 * HALF) / PART);
/** Points along a train's middle, and `more` before and behind it. */
function body(v: Service, s: number, more: number): Vec2[] {
  const out: Vec2[] = [], end = v.along[v.along.length - 1], n = Math.ceil((PARTS * (HALF + more)) / HALF);
  for (let k = 0; k <= n; k++) {
    const x = Math.max(0, Math.min(end, s + (HALF + more) * ((2 * k) / n - 1))), { at, dir } = placeOn(v, x), o = besideAt(v, x);
    out.push({ x: at.x + dir.y * o, y: at.y - dir.x * o });
  }
  return out;
}
const near = (a: Vec2[], b: Vec2[]): boolean => a.some((p) => b.some((q) => { const x = p.x - q.x, y = p.y - q.y; return x * x + y * y < APART * APART; }));

/** Whether an empty train that sets off at `t` comes too near any of these. */
function meets(run: Service, t: number, others: Service[]): boolean {
  for (let age = 0; age < run.stops[1].till; age += 2) {
    const [r] = runningOn({ ...run, phase: 0 }, age), here = middle(r).at;
    let mine: Vec2[] | null = null;
    for (const v of others) for (const o of runningOn(v, t + age)) if (dist(middle(o).at, here) < 2 * HALF + ROOM + 5 && near((mine ??= body(run, r.s, ROOM)), body(v, o.s, 0))) return true;
  }
  return false;
}

/** When a line's trains change, if they can: how long the one that came in has stood, and how long before its time the other is there. */
function changeOf(w: Service, v: Service, d: Depot, berths: number, others: Service[], ways: { go: Way; come: Way }[]): { stood: number; early: number } | null {
  const last = w.stops[w.stops.length - 1], stay = w.ends!.till - last.from, arrive = w.phase + last.from, leave = arrive + stay, of = HOURLY / w.every;
  const go = ways.map((x) => runOf(v, 'go', x.go, 0, 0)), come = ways.map((x) => runOf(v, 'come', x.come, READY, 0));
  // the way as far as the railway is the same for each berth
  const outs: number[] = [], ins: number[] = [];
  for (let x = EMPTYING; x < stay - EARLY; x += HOP) {
    const one = { ...w, retires: { of, run: 0, at: last.from + x } }, rest = others.map((o) => (o === w ? one : o));
    if (!meets(go[0], arrive + x, rest)) outs.push(x);
  }
  if (!outs.length) return null;
  const gone = others.filter((o) => o !== w && o !== v), next = others.filter((o) => o === v);
  for (let y = EARLY; y < stay - EMPTYING; y += HOP) {
    const run = come[0], start = leave - y - run.stops[1].from;
    if (!meets(run, start, gone) && !meets(run, start, [{ ...w, retires: { of, run: 0, at: last.from } }]) && !meets(run, start, next)) ins.push(y);
  }
  // the two of them and the train that goes: first as it stands, then on its way
  const held = new Map<string, boolean>(), clash = (x: number, y: number): boolean => ways.some((_, b) => {
    const c = come[(b + 1) % berths], g = go[b], start = leave - y - c.stops[1].from - (arrive + x), key = `${b}|${start.toFixed(2)}`;
    let bad = held.get(key);
    if (bad === undefined) {
      bad = false;
      // both from when the first of them sets off until the last of them stands
      for (let t = Math.min(0, start); !bad && t < Math.max(g.stops[1].till, start + c.stops[1].till) + 2; t += 1.5) {
        const p = Math.max(g.stops[0].s, runningOn(g, Math.max(0, Math.min(g.stops[1].till - 0.01, t)))[0].s), q = runningOn(c, Math.max(0, Math.min(c.stops[1].till - 0.01, t - start)))[0].s;
        if (dist(placeOn(g, p).at, placeOn(c, q).at) < 2 * HALF + ROOM + 5 && near(body(g, p, t < g.stops[1].till ? ROOM : 0), body(c, q, 0))) bad = true;
      }
      held.set(key, bad);
    }
    return bad;
  });
  for (const x of outs) for (const y of [...ins].reverse()) if (!clash(x, y)) return { stood: x, early: y };
  return null;
}

const caches = new WeakMap<City, Changes[]>();
/** Finds the changes at each depot of a city for its trains, and notes on them which of them go there. */
export function addChanges(city: City, all: Service[]): void {
  const out: Changes[] = [];
  caches.set(city, out);
  for (const depot of depotsOf(city)) {
    const node = city.rail.nodes.find((n) => n.hall?.depots?.includes(depot))!, first = (v: Service): string => (v.way > 0 ? v.route.stopIds[0] : v.route.stopIds[v.route.stopIds.length - 1]);
    const goes = all.filter((v) => v.begins && first(v) === `r${node.id}` && v.track!.some((t) => t?.edge === depot.edge)), pair = goes[0]?.track![0]?.edge;
    const others = all.filter((v) => v.track!.some((t) => t?.edge === pair || t?.edge === depot.edge));
    const lines = goes.flatMap((v) => { const w = all.find((o) => o.route === v.route && o !== v && o.ends); return w && HOURLY % w.every === 0 ? [{ v, w }] : []; }).sort((a, b) => a.w.phase - b.w.phase || (a.w.id < b.w.id ? -1 : 1));
    const berths = depot.tracks.length;
    const able = lines.flatMap(({ v, w }) => {
      const ways = depot.tracks.map((_, b) => ({ go: wayTo(city, v, depot, b, false), come: wayTo(city, v, depot, b, true) })), c = changeOf(w, v, depot, berths, others, ways);
      return c ? [{ v, w, ways, ...c }] : [];
    }).slice(0, berths > 2 ? 3 : 1);
    // one comes out as the line that it went in from: so many berths have their turn for so many lines
    const L = able.length, R = !L ? berths : L === 2 ? 3 : berths, of = (l: Service): number => HOURLY / l.every, runs: Service[] = [], at: Changes['lines'] = [];
    able.forEach(({ v, w, ways, stood, early }, j) => {
      const last = w.stops[w.stops.length - 1], run = Math.floor((j * of(w)) / L), arrive = w.phase + run * w.every + last.from, leave = arrive + w.ends!.till - last.from;
      w.retires = { of: of(w), run, at: last.from + stood };
      const ride: number[] = [], after: number[] = [];
      // each berth has its turn: every so many hours the same
      for (let h = 0; h < R; h++) {
        const b = (h * L + j) % R, g = runOf(v, `${w.id}go${b}`, ways[b].go, 0, 0), c = runOf(v, `${v.id}come${b}`, ways[(b + 1) % R].come, READY, early);
        g.phase = arrive + stood + h * HOURLY; c.phase = leave - early - c.stops[1].from + h * HOURLY;
        g.every = c.every = R * HOURLY;
        ride[b] = g.stops[1].till;
        after[b] = c.phase - g.phase;
        runs.push(g, c);
      }
      at.push({ route: v.route, first: arrive + stood, ride, out: after });
    });
    out.push({ depot, lines: at, berths: R, period: HOURLY, runs });
  }
}
export const changesOf = (city: City): Changes[] => caches.get(city) ?? [];

/** The trains that stand in a depot at a time: on which of its tracks, and of which line (null: any). */
export function parkedAt(c: Changes, t: number): { track: number; route: Service['route'] | null }[] {
  const L = c.lines.length, R = c.berths, out: ReturnType<typeof parkedAt> = [];
  if (!L) return c.depot.tracks.flatMap((_, track) => (c.depot.tracks.length > 2 && !track ? [] : [{ track, route: null }]));
  /** When the train of a change goes in to its berth, and when it comes out again. */
  const start = (q: number): number => c.lines[((q % L) + L) % L].first + Math.floor(q / L) * c.period;
  const now = Math.floor((t - c.lines[0].first) / c.period) * L + L;
  for (let b = 0; b < c.depot.tracks.length; b++) {
    if (b >= R) { out.push({ track: b, route: null }); continue; }
    let q = now;
    while ((((q - b) % R) + R) % R || start(q) + c.lines[((q % L) + L) % L].ride[b] > t) q--;
    const next = q + R - 1, line = c.lines[((next % L) + L) % L];
    // it comes out as the line that it went in from
    if (t < start(next) + line.out[((next % R) + R) % R]) out.push({ track: b, route: line.route });
  }
  return out;
}

/** The empty trains on their way at a time. */
export const emptiesOn = (city: City, t: number): Running[] => changesOf(city).flatMap((c) => c.runs.flatMap((v) => runningOn(v, t)));
