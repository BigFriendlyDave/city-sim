import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed } from '../core/rng';
import type { City, Plot } from '../model/types';
import { plotIndex } from '../people/query';
import { OCC_WORKER } from '../people/types';
import type { Population } from '../people/types';
import { carById, carsAround, carsOnBlock } from '../street/cars';
import type { ParkedCar } from '../street/cars';
import { worldOf } from '../street/scene';
import { describe, front, keeperOf, lookOf, ringCars, type CarSpot } from './cars';
import { skippedTown, type Reaction } from './react';
import { eveningOf, inEvening, whereIs } from './routine';
import type { Ring } from './types';
import { callersOf, caseHosts, hostOf } from './visits';
import { worksOf } from './works';

// Where every car is at any time. A car's own space is the one it is named after, near its keeper's home. The cars that
// move follow their keepers: to a space near work on weekdays, and out of sight while the keeper is out. They are the
// suspects' and about half of everyone else's, so that a car that moves marks nobody. By day a car stands only in a space
// that another has left to go to work, so no two share one; and on an evening out, outside whoever its keeper calls on, in
// one whose own keeper is out that evening every week. Nothing is stored.

/** A car away at work stands within this of the job (a suspect's further off if there is nothing nearer), and nobody drives to a job this near their car (m). */
const BY_WORK = 200, FURTHER = 400, WALK = 250;
/** A keeper's car is this near their home (m); see KEEPER in cars.ts. */
const BY_HOME = 60;
/** How many of a workplace's staff who might drive are tried for each space by it, so that a big one takes no longer than it need. */
const TRIES = 3;
/** A caller's car stands within this of the home they are at (a suspect's further off if there is nothing nearer) (m). */
const BY_HOST = 100, BY_HOST_FURTHER = 150;
/** The mood step from which the ring's people no longer call on one another. */
const WARY = 2;

interface Traffic {
  /** The keeper whose movements each car follows, or null for one that never moves. */
  driver: Map<string, number | null>;
  carOf: Map<number, ParkedCar | null>;
  /** The people of the case at work: which space each one's car takes, and who has each space. */
  day: Map<number, { space: ParkedCar; spot: CarSpot | null /* if it can be told of */ }>;
  held: Map<string, number>;
  /** By workplace plot: whose car is in which space, both ways. */
  filled: Map<string, { bySpace: Map<string, ParkedCar>; byPerson: Map<number, ParkedCar> }>;
  serves: Map<string, string | null>;
  /** What the case's cars look like, so that no other passes for one by day. */
  looks: Set<string>;
  /** The case's own visits, by caller and by space. */
  calls: { byPerson: Map<number, Visit>; bySpace: Map<string, Visit> } | null;
  /** Everyone else's, by the stretch of road they park on. */
  blocks: Map<string, { byPerson: Map<number, Visit>; bySpace: Map<string, Visit> }>;
}

/** Someone's car, where it stands while they call on someone, and on which day of every week (0 is Monday). */
export interface Visit { by: number; host: number; car: ParkedCar; space: ParkedCar; dow: number }
const traffics = new WeakMap<Ring, Traffic>();

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const inCase = (ring: Ring, i: number): boolean => ring.level.has(i) || ring.decoy === i;

function trafficOf(city: City, pop: Population, ring: Ring): Traffic {
  let tr = traffics.get(ring);
  if (tr) return tr;
  const cars = ringCars(city, pop, ring);
  tr = { driver: new Map(), carOf: new Map(), day: new Map(), held: new Map(), filled: new Map(), serves: new Map(), looks: new Set([...cars.values()].map((s) => lookOf(s.car))), calls: null, blocks: new Map() };
  traffics.set(ring, tr);
  for (const [i, { car }] of cars) {
    const at = commute(city, pop, ring, i);
    if (!at) continue;
    const within = (r: number): ParkedCar[] => carsAround(city, at, r).filter((s) => s.id !== car.id && !tr!.held.has(s.id) && frees(city, pop, ring, s)).sort((a, b) => dist(a.at, at) - dist(b.at, at) || byId(a, b));
    const near = within(BY_WORK), free = near.length ? near : within(FURTHER).slice(0, 4);
    if (!free.length) continue; // out of sight all day
    // one that a clue can tell of, if there is one
    const spots = free.map((s) => describe(city, car, s, 'weekdays')).filter((s): s is CarSpot => s !== null);
    const n = deriveSeed((deriveSeed(city.seed, 'daycar') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, `${i}`);
    const spot = spots.length ? spots[n % spots.length] : null, space = spot?.space ?? free[n % free.length];
    tr.day.set(i, { space, spot });
    tr.held.set(space.id, i);
  }
  return tr;
}

/** Does this ordinary person's car move, if they keep one? */
const drives = (city: City, i: number): boolean => deriveSeed(city.seed, `drives:${i}`) % 2 === 0;

/** The one car of person i that follows them, or null. */
function carOf(city: City, pop: Population, ring: Ring, i: number): ParkedCar | null {
  if (inCase(ring, i)) return ringCars(city, pop, ring).get(i)?.car ?? null;
  const memo = trafficOf(city, pop, ring).carOf;
  let car = memo.get(i);
  if (car === undefined) {
    const plot = city.plots[pop.plot[i]];
    car = !drives(city, i) ? null
      : carsAround(city, front(plot), BY_HOME, plot.streetId).sort(byId).find((c) => keeperOf(city, pop, ring, c) === i) ?? null;
    memo.set(i, car);
  }
  return car;
}

/** Whose movements this car follows, or null if it never moves. */
function driverOf(city: City, pop: Population, ring: Ring, car: ParkedCar): number | null {
  const memo = trafficOf(city, pop, ring).driver;
  let i = memo.get(car.id);
  if (i === undefined) {
    i = keeperOf(city, pop, ring, car);
    if (i !== null && carOf(city, pop, ring, i)?.id !== car.id) i = null;
    memo.set(car.id, i);
  }
  return i;
}

/** The front of the place person i drives to work at, or null if they do not. */
function commute(city: City, pop: Population, ring: Ring, i: number): Vec2 | null {
  if (pop.occupation[i] !== OCC_WORKER || pop.work[i] < 0) return null;
  const at = front(city.plots[plotIndex(city, pop, city.businesses[pop.work[i]].plotId)]), car = carOf(city, pop, ring, i);
  return car && dist(car.at, at) > WALK ? at : null;
}

/** Is this space empty on weekdays from nine to five but for whoever comes to work by it? */
function frees(city: City, pop: Population, ring: Ring, space: ParkedCar): boolean {
  const i = driverOf(city, pop, ring, space);
  return i !== null && commute(city, pop, ring, i) !== null;
}

/** The workplace whose staff may use this space by day: one of those near it. */
function servesOf(city: City, pop: Population, ring: Ring, space: ParkedCar): string | null {
  const memo = trafficOf(city, pop, ring).serves;
  let id = memo.get(space.id);
  if (id === undefined) {
    const { atPlot } = worksOf(city, pop), { x, y } = space.at;
    const near = [...worldOf(city).plots.query({ minX: x - BY_WORK, minY: y - BY_WORK, maxX: x + BY_WORK, maxY: y + BY_WORK })]
      .filter((p) => atPlot.has(p.id) && dist(front(p), space.at) <= BY_WORK).sort(byId);
    id = near.length ? near[deriveSeed(city.seed, `serves:${space.id}`) % near.length].id : null;
    memo.set(space.id, id);
  }
  return id;
}

/** The staff cars of one workplace by day, but for the case's own. */
function fill(city: City, pop: Population, ring: Ring, plotId: string): { bySpace: Map<string, ParkedCar>; byPerson: Map<number, ParkedCar> } {
  const tr = trafficOf(city, pop, ring);
  let out = tr.filled.get(plotId);
  if (out) return out;
  out = { bySpace: new Map(), byPerson: new Map() };
  tr.filled.set(plotId, out);
  const { staff, atPlot } = worksOf(city, pop);
  const at = front(city.plots[plotIndex(city, pop, plotId)]);
  const spaces = carsAround(city, at, BY_WORK)
    .filter((s) => !tr.held.has(s.id) && servesOf(city, pop, ring, s) === plotId && frees(city, pop, ring, s)).sort(byId);
  if (!spaces.length) return out;
  const order = (i: number): number => deriveSeed(city.seed, `staffcar:${i}`);
  const people = (atPlot.get(plotId) ?? []).flatMap((b) => staff[b]).filter((i) => !inCase(ring, i) && drives(city, i) && dist(front(city.plots[pop.plot[i]]), at) > WALK - BY_HOME)
    .map((i) => ({ i, n: order(i) })).sort((a, b) => a.n - b.n || a.i - b.i).slice(0, spaces.length * TRIES);
  let next = 0;
  for (const { i } of people) {
    if (next >= spaces.length) break;
    const car = carOf(city, pop, ring, i);
    if (!car || !commute(city, pop, ring, i) || tr.looks.has(lookOf(car))) continue;
    out.bySpace.set(spaces[next].id, car);
    out.byPerson.set(i, spaces[next++]);
  }
  return out;
}

/** The evening of the week on which this space is always empty but for a caller's car, or null. */
function emptyOn(city: City, pop: Population, ring: Ring, space: ParkedCar): number | null {
  const i = driverOf(city, pop, ring, space);
  return i === null || inCase(ring, i) ? null : eveningOf(city, pop, i);
}

/** The case's own visits. */
function callsOf(city: City, pop: Population, ring: Ring): NonNullable<Traffic['calls']> {
  const tr = trafficOf(city, pop, ring);
  if (tr.calls) return tr.calls;
  const out = (tr.calls = { byPerson: new Map<number, Visit>(), bySpace: new Map<string, Visit>() });
  for (const [by, host] of caseHosts(city, pop, ring)) {
    const car = carOf(city, pop, ring, by), dow = eveningOf(city, pop, by);
    if (!car || dow === null) continue;
    const at = front(city.plots[pop.plot[host]]);
    const free = (r: number): ParkedCar[] => carsAround(city, at, r)
      .filter((s) => !out.bySpace.has(s.id) && emptyOn(city, pop, ring, s) === dow && describe(city, car, s, 'evenings')).sort((a, b) => dist(a.at, at) - dist(b.at, at) || byId(a, b));
    const space = [...free(BY_HOST), ...free(BY_HOST_FURTHER)][0];
    if (!space) continue;
    const v: Visit = { by, host, car, space, dow };
    out.byPerson.set(by, v);
    out.bySpace.set(space.id, v);
  }
  return out;
}

/** A stretch of road, by the start of the ids of the spaces along it. */
const blockOf = (space: ParkedCar): string => space.id.split(':')[0];
const plotBlocks = new WeakMap<City, Map<string, string | null>>();
/** The stretch of road that callers at this plot park on. */
function blockBy(city: City, plot: Plot): string | null {
  let m = plotBlocks.get(city);
  if (!m) plotBlocks.set(city, (m = new Map()));
  let b = m.get(plot.id);
  if (b === undefined) {
    const at = front(plot), near = carsAround(city, at, BY_HOST, plot.streetId).sort((p, q) => dist(p.at, at) - dist(q.at, at) || byId(p, q))[0];
    m.set(plot.id, (b = near ? blockOf(near) : null));
  }
  return b;
}

/** The visits of people outside the case to homes on one stretch of road. */
function visitsOn(city: City, pop: Population, ring: Ring, streetId: string, block: string): { byPerson: Map<number, Visit>; bySpace: Map<string, Visit> } {
  const tr = trafficOf(city, pop, ring);
  let out = tr.blocks.get(block);
  if (out) return out;
  out = { byPerson: new Map(), bySpace: new Map() };
  tr.blocks.set(block, out);
  const mine = callsOf(city, pop, ring);
  const all = carsOnBlock(city, block), open = all.filter((s) => !mine.bySpace.has(s.id)).map((space) => ({ space, dow: emptyOn(city, pop, ring, space) })).filter((s) => s.dow !== null);
  if (!open.length) return out;
  const r = BY_HOST, xs = all.map((s) => s.at.x), ys = all.map((s) => s.at.y);
  const box = { minX: Math.min(...xs) - r, minY: Math.min(...ys) - r, maxX: Math.max(...xs) + r, maxY: Math.max(...ys) + r };
  const plots = [...worldOf(city).plots.query(box)].filter((p) => p.streetId === streetId && blockBy(city, p) === block).sort(byId);
  for (const p of plots) {
    const k = plotIndex(city, pop, p.id);
    for (let host = pop.homeStart[pop.homeKey[k]]; host < pop.homeStart[pop.homeKey[k + 1]]; host++) {
      for (const by of callersOf(city, pop, host)) {
        if (!open.length) return out;
        if (inCase(ring, by) || !drives(city, by)) continue;
        const dow = eveningOf(city, pop, by)!, n = open.findIndex((s) => s.dow === dow && dist(s.space.at, front(p)) <= BY_HOST_FURTHER);
        if (n < 0) continue;
        const car = carOf(city, pop, ring, by);
        if (!car || tr.looks.has(lookOf(car))) continue;
        const v: Visit = { by, host, car, space: open.splice(n, 1)[0].space, dow };
        out.byPerson.set(by, v);
        out.bySpace.set(v.space.id, v);
      }
    }
  }
  return out;
}

/** The visit this person pays every week, or null. */
export function visitOf(city: City, pop: Population, ring: Ring, i: number): Visit | null {
  if (inCase(ring, i)) return callsOf(city, pop, ring).byPerson.get(i) ?? null;
  const host = drives(city, i) ? hostOf(city, pop, i) : null;
  if (host === null) return null;
  const plot = city.plots[pop.plot[host]], block = blockBy(city, plot);
  return block === null ? null : visitsOn(city, pop, ring, plot.streetId, block).byPerson.get(i) ?? null;
}

/** The visit that has a car in this space every week, or null. */
export function visitIn(city: City, pop: Population, ring: Ring, space: ParkedCar): Visit | null {
  return callsOf(city, pop, ring).bySpace.get(space.id)
    ?? (emptyOn(city, pop, ring, space) === null ? null : visitsOn(city, pop, ring, space.streetId, blockOf(space)).bySpace.get(space.id) ?? null);
}

/** The visits that have a car near this point every week, of those still paid at this mood. */
export function visitsNear(city: City, pop: Population, ring: Ring, at: Vec2, r: number, step: number): Visit[] {
  return carsAround(city, at, r).sort(byId).flatMap((s) => visitIn(city, pop, ring, s) ?? []).filter((v) => step < WARY || !ring.level.has(v.by));
}

/** Is this visit being paid at time t? Not if whoever it is to happens to be out. */
function paying(city: City, pop: Population, ring: Ring, v: Visit, t: number, react?: Reaction): boolean {
  return inEvening(t) && Math.floor(t / 1440) % 7 === v.dow && !(react && ring.level.has(v.by) && (react.step >= WARY || skippedTown(ring, t, react.since) === v.by))
    && whereIs(city, pop, v.host, t, nowOf(ring, react)) === 'home';
}

type Now = { ring: Ring; step: number; since: number | null };
const nowOf = (ring: Ring, react: Reaction | undefined): Now | undefined => react && { ring, step: react.step, since: react.since };

/** The space this car stands in at time t, or null while it is out of sight. */
export function standsAt(city: City, pop: Population, ring: Ring, car: ParkedCar, t: number, react?: Reaction): ParkedCar | null {
  const i = driverOf(city, pop, ring, car);
  if (i === null) return car;
  const at = whereIs(city, pop, i, t, nowOf(ring, react));
  if (at === 'home') return car;
  if (at === 'out' && inEvening(t)) {
    const v = visitOf(city, pop, ring, i);
    return v && paying(city, pop, ring, v, t, react) ? v.space : null;
  }
  if (at !== 'work') return null;
  if (!commute(city, pop, ring, i)) return car;
  if (inCase(ring, i)) return trafficOf(city, pop, ring).day.get(i)?.space ?? null;
  return fill(city, pop, ring, city.businesses[pop.work[i]].plotId).byPerson.get(i) ?? null;
}

/** The car standing in this space at time t, or null. A space is known by the car that has it at home. */
export function carIn(city: City, pop: Population, ring: Ring, space: ParkedCar, t: number, react?: Reaction): ParkedCar | null {
  const own = standsAt(city, pop, ring, space, t, react);
  if (own?.id === space.id) return space;
  if (inEvening(t)) {
    const v = visitIn(city, pop, ring, space);
    return v && paying(city, pop, ring, v, t, react) ? v.car : null;
  }
  if (!frees(city, pop, ring, space)) return null;
  const tr = trafficOf(city, pop, ring), i = tr.held.get(space.id), plotId = i === undefined ? servesOf(city, pop, ring, space) : null;
  const visitor = i !== undefined ? ringCars(city, pop, ring).get(i)!.car : plotId === null ? undefined : fill(city, pop, ring, plotId).bySpace.get(space.id);
  return visitor && standsAt(city, pop, ring, visitor, t, react)?.id === space.id ? visitor : null;
}

/** What stands in each of these spaces at time t; null for an empty one, or no such space. */
export function parkedIn(city: City, pop: Population, ring: Ring, spaces: string[], t: number, react?: Reaction): (ParkedCar | null)[] {
  return spaces.map((id) => { const s = carById(city, id); return s && carIn(city, pop, ring, s, t, react); });
}

/** Where a clue or a witness may say that person i's car is to be found: by home, and by work if it goes there. */
export function spotsOf(city: City, pop: Population, ring: Ring, i: number): CarSpot[] {
  const home = ringCars(city, pop, ring).get(i);
  if (!home) return [];
  const work = trafficOf(city, pop, ring).day.get(i)?.spot;
  return [{ ...home, when: commute(city, pop, ring, i) ? 'evenings' : 'most days' }, ...(work ? [work] : [])];
}
