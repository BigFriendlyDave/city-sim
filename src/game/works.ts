import type { City } from '../model/types';
import type { Population } from '../people/types';

/** The staff of every business, and the businesses on every plot. */
export interface Works { staff: number[][]; atPlot: Map<string, number[]> }
const indexes = new WeakMap<Population, Works>();
export function worksOf(city: City, pop: Population): Works {
  let c = indexes.get(pop);
  if (!c) {
    c = { staff: city.businesses.map(() => []), atPlot: new Map() };
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) c.staff[pop.work[i]].push(i);
    for (let b = 0; b < city.businesses.length; b++) {
      const l = c.atPlot.get(city.businesses[b].plotId);
      if (l) l.push(b); else c.atPlot.set(city.businesses[b].plotId, [b]);
    }
    indexes.set(pop, c);
  }
  return c;
}
