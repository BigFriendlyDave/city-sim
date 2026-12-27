import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed } from '../core/rng';
import { isReal } from '../gen/names';
import type { City, Plot, Street } from '../model/types';
import { plotIndex } from '../people/query';
import { personName } from '../people/register';
import type { Population } from '../people/types';
import { carById, carsOn } from '../street/cars';
import type { ParkedCar } from '../street/cars';
import { worldOf } from '../street/scene';
import type { Ring } from './types';

// Whose the parked cars are. A member's car is one that stands near their home anyway, so nothing in the street marks
// it; any other car is an ordinary resident's. Nothing is stored in the city.

/** Where to look for a car, as a clue or a witness puts it. `ends` is the end of its plate; `plotId` a place to go. */
export interface CarSpot { car: ParkedCar; ends: string; street: string; near: string; plotId: string }

/** A member's car stands within this of their home, and this near the cross street that is named (m). */
const BY_HOME = 60, BY_CORNER = 150;
/** How near a car the detective must be to check its plate (m). */
export const REACH = 200;
/** An ordinary car's keeper lives within this of it (m). */
const KEEPER = 60;
const ADULT = 18;

/** The middle of a plot's front. */
const front = (p: Plot): Vec2 => ({ x: (p.footprint[0].x + p.footprint[1].x) / 2, y: (p.footprint[0].y + p.footprint[1].y) / 2 });

interface Index { streets: Map<string, Street>; plots: Map<string, Plot[]>; atNode: Map<number, string[]>; nodes: Map<number, Vec2> }
const indexes = new WeakMap<City, Index>();
function indexOf(city: City): Index {
  let ix = indexes.get(city);
  if (ix) return ix;
  ix = { streets: new Map(city.streets.map((s) => [s.id, s])), plots: new Map(), atNode: new Map(), nodes: new Map(city.roads.nodes.map((n) => [n.id, { x: n.x, y: n.y }])) };
  for (const p of city.plots) {
    if (p.type === 'gap_site' || p.type === 'car_park') continue;
    const l = ix.plots.get(p.streetId);
    if (l) l.push(p); else ix.plots.set(p.streetId, [p]);
  }
  for (const e of city.roads.edges) {
    if (e.streetId === undefined) continue;
    for (const id of [e.a, e.b]) {
      const l = ix.atNode.get(id);
      if (!l) ix.atNode.set(id, [e.streetId]); else if (!l.includes(e.streetId)) l.push(e.streetId);
    }
  }
  indexes.set(city, ix);
  return ix;
}

/** The streets that cross this one, and where. */
function corners(city: City, street: Street): { at: Vec2; name: string }[] {
  const ix = indexOf(city), ids = new Set(street.edgeIds), seen = new Set<number>(), out: { at: Vec2; name: string }[] = [];
  for (const e of city.roads.edges) {
    if (!ids.has(e.id)) continue;
    for (const n of [e.a, e.b]) {
      if (seen.has(n)) continue;
      seen.add(n);
      const other = ix.atNode.get(n)!.map((id) => ix.streets.get(id)!.name).filter((name) => name !== street.name).sort()[0];
      if (other !== undefined) out.push({ at: ix.nodes.get(n)!, name: other });
    }
  }
  return out;
}

const nearestTo = <T>(list: T[], at: (x: T) => Vec2, p: Vec2): T | null => {
  let best: T | null = null, d = Infinity;
  for (const x of list) { const k = dist(at(x), p); if (k < d) { d = k; best = x; } }
  return best;
};

const ringCarMaps = new WeakMap<Ring, Map<number, CarSpot>>();

/** The cars of the ring's members and of the decoy: those who have one that can be described and found. */
export function ringCars(city: City, pop: Population, ring: Ring): Map<number, CarSpot> {
  let out = ringCarMaps.get(ring);
  if (out) return out;
  out = new Map();
  ringCarMaps.set(ring, out);
  const ix = indexOf(city), taken = new Set<string>();
  for (const i of [...ring.members, ring.decoy].sort((a, b) => a - b)) {
    const plot = city.plots[pop.plot[i]], home = front(plot), street = ix.streets.get(plot.streetId);
    if (!street || isReal(street.name)) continue;
    const all = carsOn(city, street), cross = corners(city, street);
    const spots: CarSpot[] = [];
    for (const car of all.filter((c) => dist(c.at, home) <= BY_HOME && !taken.has(c.id)).sort((a, b) => dist(a.at, home) - dist(b.at, home) || (a.id < b.id ? -1 : 1))) {
      const ends = car.plate.slice(-2);
      if (all.some((c) => c.id !== car.id && c.words === car.words && c.plate.endsWith(ends))) continue;
      const corner = nearestTo(cross, (c) => c.at, car.at);
      if (!corner || dist(corner.at, car.at) > BY_CORNER) continue;
      // a place by the corner, not by the car: the player has to look
      const place = nearestTo(ix.plots.get(street.id) ?? [], front, corner.at);
      if (!place || dist(front(place), car.at) > REACH) continue;
      spots.push({ car, ends, street: street.name, near: corner.name, plotId: place.id });
    }
    if (!spots.length) continue;
    // one of the nearest few, so that the nearest car is no giveaway
    const pick = spots[deriveSeed((deriveSeed(city.seed, 'cars') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, `${i}`) % Math.min(4, spots.length)];
    taken.add(pick.car.id);
    out.set(i, pick);
  }
  return out;
}

/** Whose car this is: a member's or the decoy's own, else a grown-up who lives by it; null if nobody does. */
export function keeperOf(city: City, pop: Population, ring: Ring, car: ParkedCar): number | null {
  for (const [i, spot] of ringCars(city, pop, ring)) if (spot.car.id === car.id) return i;
  const r = KEEPER, near = (worldOf(city).plots.query({ minX: car.at.x - r, minY: car.at.y - r, maxX: car.at.x + r, maxY: car.at.y + r }));
  const people: number[] = [];
  for (const p of [...near].filter((q) => q.streetId === car.streetId && dist(front(q), car.at) <= r).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const k = plotIndex(city, pop, p.id);
    for (let i = pop.homeStart[pop.homeKey[k]]; i < pop.homeStart[pop.homeKey[k + 1]]; i++) {
      if (pop.age[i] >= ADULT && !ring.level.has(i) && i !== ring.decoy && !isReal(personName(pop, i))) people.push(i);
    }
  }
  return people.length ? people[deriveSeed(city.seed, `keeper:${car.id}`) % people.length] : null;
}

/** The car of this id, whether someone at the front of this plot could walk up to it, and a plot by it. */
export function carInReach(city: City, pop: Population, carId: string, plotId: string): { car: ParkedCar; near: boolean; by: string | null } | null {
  const car = carById(city, carId), k = plotIndex(city, pop, plotId);
  if (!car || k < 0) return null;
  const by = nearestTo(indexOf(city).plots.get(car.streetId) ?? [], front, car.at);
  return { car, near: dist(front(city.plots[k]), car.at) <= REACH, by: by && dist(front(by), car.at) <= REACH ? by.id : null };
}
