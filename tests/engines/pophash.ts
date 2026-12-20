import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import { fnv1a32, hashNumbers } from '../../src/core/hash';

/** Digest of every column of the register for one city. Bundled into QuickJS by the engine test and imported directly for V8. */
export function popHash(seed: number, size: number): { h: number; count: number } {
  const pop = buildPopulation(generateCity(seed, { size }));
  let h = fnv1a32('population');
  const cols: ArrayLike<number>[] = [pop.plot, pop.dwelling, pop.member, pop.sex, pop.age, pop.role, pop.given, pop.surname, pop.occupation,
    pop.work, pop.study, pop.homeStart, pop.homeKey, pop.relStart, pop.relTo, pop.relKind];
  for (const c of cols) { h = hashNumbers([c.length], h); h = hashNumbers(c, h); }
  return { h, count: pop.count };
}
