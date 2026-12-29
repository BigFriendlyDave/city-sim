import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { plotIndex } from '../people/query';
import { OCC_WORKER } from '../people/types';
import type { Population } from '../people/types';
import { carById, carsAround } from '../street/cars';
import type { ParkedCar } from '../street/cars';
import { worldOf } from '../street/scene';
import { describe, front, keeperOf, ringCars, type CarSpot } from './cars';
import type { Reaction } from './react';
import { whereIs } from './routine';
import type { Ring } from './types';
import { worksOf } from './works';

// Where every car is at any time. A car's own space is the one it is named after, near its keeper's home. The cars that
// move follow their keepers: to a space near work on weekdays, and out of sight while the keeper is out. They are the
// suspects' and about half of everyone else's, so that a car that moves marks nobody. By day a car stands only in a space
// that another has left to go to work, so no two share one. Nothing is stored.

/** A car away at work stands within this of the job (a suspect's further off if there is nothing nearer), and nobody drives to a job this near their car (m). */
const BY_WORK = 200, FURTHER = 400, WALK = 250;
/** A keeper's car is this near their home (m); see KEEPER in cars.ts. */
const BY_HOME = 60;
/** How many of a workplace's staff who might drive are tried for each space by it, so that a big one takes no longer than it need. */
const TRIES = 3;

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
}
const traffics = new WeakMap<Ring, Traffic>();

const look = (c: ParkedCar): string => `${c.words}|${c.plate.slice(-2)}`;
const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const inCase = (ring: Ring, i: number): boolean => ring.level.has(i) || ring.decoy === i;

function trafficOf(city: City, pop: Population, ring: Ring): Traffic {
  let tr = traffics.get(ring);
  if (tr) return tr;
  const cars = ringCars(city, pop, ring);
  tr = { driver: new Map(), carOf: new Map(), day: new Map(), held: new Map(), filled: new Map(), serves: new Map(), looks: new Set([...cars.values()].map((s) => look(s.car))) };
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
    if (!car || !commute(city, pop, ring, i) || tr.looks.has(look(car))) continue;
    out.bySpace.set(spaces[next].id, car);
    out.byPerson.set(i, spaces[next++]);
  }
  return out;
}

type Now = { ring: Ring; step: number; since: number | null };
const nowOf = (ring: Ring, react: Reaction | undefined): Now | undefined => react && { ring, step: react.step, since: react.since };

/** The space this car stands in at time t, or null while it is out of sight. */
export function standsAt(city: City, pop: Population, ring: Ring, car: ParkedCar, t: number, react?: Reaction): ParkedCar | null {
  const i = driverOf(city, pop, ring, car);
  if (i === null) return car;
  const at = whereIs(city, pop, i, t, nowOf(ring, react));
  if (at === 'home') return car;
  if (at !== 'work') return null;
  if (!commute(city, pop, ring, i)) return car;
  if (inCase(ring, i)) return trafficOf(city, pop, ring).day.get(i)?.space ?? null;
  return fill(city, pop, ring, city.businesses[pop.work[i]].plotId).byPerson.get(i) ?? null;
}

/** The car standing in this space at time t, or null. A space is known by the car that has it at home. */
export function carIn(city: City, pop: Population, ring: Ring, space: ParkedCar, t: number, react?: Reaction): ParkedCar | null {
  const own = standsAt(city, pop, ring, space, t, react);
  if (own?.id === space.id) return space;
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
