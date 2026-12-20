import type { City } from '../model/types';
import { dwellingLabel, plotIndex } from '../people/query';
import { personId, personName } from '../people/register';
import type { Population } from '../people/types';
import { planHome } from './plan';
import type { HomePlan } from './types';

/** What the page needs to draw one home: its plan, its address, who lives there and what its belongings mention. */
export interface HomeView extends HomePlan {
  /** The formatted address, with the flat. */
  label: string;
  plotId: string;
  dwelling: number;
  /** The residents, in register order, so the page can name owners and sleepers (`index` is the register index). */
  people: { index: number; id: string; name: string; age: number }[];
  /**
   * Keyed `${kind}:${index}` for every `mentions` among the things: a person's name with their id and home plot, or a
   * business's name with its plot.
   */
  mentionLabels: Record<string, { label: string; id?: string; plotId?: string }>;
}

/** The `home` query's argument `${plotId}|${dwelling}`, split on the last '|' (plot ids contain '|'); null if malformed. */
export function parseHomeArg(arg: string): { plotId: string; dwelling: number } | null {
  const bar = arg.lastIndexOf('|');
  if (bar <= 0) return null;
  const d = arg.slice(bar + 1);
  if (!/^\d+$/.test(d)) return null;
  return { plotId: arg.slice(0, bar), dwelling: Number(d) };
}

/** One dwelling's plan with its address, residents and mention labels; null for an unknown plot or dwelling. */
export function homeView(city: City, pop: Population, plotId: string, dwelling: number): HomeView | null {
  const pi = plotIndex(city, pop, plotId);
  if (pi < 0 || !Number.isInteger(dwelling) || dwelling < 0) return null;
  const k = pop.homeKey[pi] + dwelling;
  if (k >= pop.homeKey[pi + 1]) return null;
  const plan = planHome(city, pop, pi, dwelling);
  const people: HomeView['people'] = [];
  for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) people.push({ index: i, id: personId(city, pop, i), name: personName(pop, i), age: pop.age[i] });
  const mentionLabels: HomeView['mentionLabels'] = {};
  for (const t of plan.things) {
    const m = t.mentions;
    if (!m) continue;
    const key = `${m.kind}:${m.index}`;
    if (mentionLabels[key]) continue;
    if (m.kind === 'person') {
      mentionLabels[key] = { label: personName(pop, m.index), id: personId(city, pop, m.index), plotId: city.plots[pop.plot[m.index]].id };
    } else {
      const b = city.businesses[m.index];
      mentionLabels[key] = { label: b.name, plotId: b.plotId };
    }
  }
  return { ...plan, label: dwellingLabel(city.plots[pi], dwelling), plotId, dwelling, people, mentionLabels };
}
