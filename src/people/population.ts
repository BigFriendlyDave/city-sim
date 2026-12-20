import type { City } from '../model/types';
import { buildHouseholds } from './households';
import { linkFamilies } from './family';
import { assignWork } from './work';
import type { Population } from './types';

export { relativesOf } from './family';
export { staffOf } from './work';
export type { RelKind } from './types';

/** The city's people: households, family across homes, jobs and schooling. Seeded from the city's own seed. */
export function buildPopulation(city: City): Population {
  const pop = buildHouseholds(city, city.seed);
  linkFamilies(city, pop, city.seed);
  assignWork(city, pop, city.seed);
  return pop;
}
