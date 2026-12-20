import type { City } from '../model/types';
import { GIVEN_NAMES, SURNAMES_P } from './peoplenames';
import type { Population } from './types';

/** Stable id: `${plotId}.${dwellingIndex}.${memberIndex}`. */
export function personId(city: City, pop: Population, i: number): string {
  return `${city.plots[pop.plot[i]].id}.${pop.dwelling[i]}.${pop.member[i]}`;
}

export function personName(pop: Population, i: number): string {
  return `${GIVEN_NAMES[pop.given[i]]} ${SURNAMES_P[pop.surname[i]]}`;
}

/** The people in one plot, grouped by dwelling in order. Costs the number of people in the plot. */
export function peopleAt(pop: Population, plotIndex: number): { dwelling: number; people: number[] }[] {
  const out: { dwelling: number; people: number[] }[] = [];
  if (plotIndex < 0 || plotIndex + 1 >= pop.homeKey.length) return out;
  const k0 = pop.homeKey[plotIndex], k1 = pop.homeKey[plotIndex + 1];
  for (let k = k0; k < k1; k++) {
    const people: number[] = [];
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) people.push(i);
    if (people.length) out.push({ dwelling: k - k0, people });
  }
  return out;
}
