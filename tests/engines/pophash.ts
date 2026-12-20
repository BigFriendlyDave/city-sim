import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';
import { planHome } from '../../src/homes/plan';
import { fnv1a32, hashNumbers } from '../../src/core/hash';

/** Digest of every column of a register. */
function hashPop(pop: Population): { h: number; count: number } {
  let h = fnv1a32('population');
  const cols: ArrayLike<number>[] = [pop.plot, pop.dwelling, pop.member, pop.sex, pop.age, pop.role, pop.given, pop.surname, pop.occupation,
    pop.work, pop.study, pop.homeStart, pop.homeKey, pop.relStart, pop.relTo, pop.relKind];
  for (const c of cols) { h = hashNumbers([c.length], h); h = hashNumbers(c, h); }
  return { h, count: pop.count };
}

/** Digest of `n` home plans spread evenly over the plots with dwellings (one dwelling each, varied). */
function hashHomes(city: City, pop: Population, n: number): { h: number; homes: number; rooms: number; things: number } {
  const plots: number[] = [];
  city.plots.forEach((p, i) => { if (p.dwellings > 0) plots.push(i); });
  let h = fnv1a32('homes'), rooms = 0, things = 0;
  for (let k = 0; k < n; k++) {
    const pi = plots[Math.floor((k * plots.length) / n)];
    const plan = planHome(city, pop, pi, k % city.plots[pi].dwellings);
    rooms += plan.rooms.length; things += plan.things.length;
    h = fnv1a32(JSON.stringify(plan), h);
  }
  return { h, homes: n, rooms, things };
}

/** Digest of every column of the register for one city. Bundled into QuickJS by the engine test and imported directly for V8. */
export function popHash(seed: number, size: number): { h: number; count: number } {
  return hashPop(buildPopulation(generateCity(seed, { size })));
}

/** The register's digest and that of 20 home plans, from one city and register (building the register twice in QuickJS is slow). */
export function popAndHomesHash(seed: number, size: number): { pop: { h: number; count: number }; homes: { h: number; homes: number; rooms: number; things: number } } {
  const city = generateCity(seed, { size });
  const pop = buildPopulation(city);
  return { pop: hashPop(pop), homes: hashHomes(city, pop, 20) };
}
