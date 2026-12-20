import { makeRng, deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import type { Population } from '../people/types';
import { planFurniture } from './furniture';
import { planLayout } from './layout';
import { planThings } from './things';
import type { HomePlan } from './types';

export type { Furniture, HomePlan, Thing } from './types';

/**
 * The seed of one dwelling's own draws: the plot, the city's 'home' stream and the dwelling, then a sub-label so
 * changing one stage does not reshuffle another.
 */
const dwellingSeed = (city: City, plotIndex: number, dwelling: number, label: string): number =>
  deriveSeed((city.plots[plotIndex].seed ^ deriveSeed(city.seed, 'home') ^ Math.imul(dwelling + 1, 0x9e3779b1)) >>> 0, label);

/** A dwelling's floor plan, furniture and belongings: made on demand, the same every time, never stored. */
export function planHome(city: City, pop: Population, plotIndex: number, dwelling: number): HomePlan {
  const layout = planLayout(city, pop, plotIndex, dwelling);
  const furniture = planFurniture(pop, layout, makeRng(dwellingSeed(city, plotIndex, dwelling, 'home-furniture')));
  const things = planThings(city, pop, layout, furniture, makeRng(dwellingSeed(city, plotIndex, dwelling, 'home-things')));
  return { ...layout, furniture, things };
}
