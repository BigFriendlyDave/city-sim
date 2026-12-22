import { parseHomeArg } from '../homes/query';
import type { City } from '../model/types';
import { personIndex, plotIndex } from '../people/query';
import type { Population } from '../people/types';
import type { Act } from './protocol';
import { tieKind } from './ring';
import type { Ring } from './types';

// How alarmed the ring is: a pure function of the ring and of what the player had done by the last 07:00, never
// stored and never sent to the page. A day runs from 07:00 to 07:00: each act in it that touches the ring adds heat,
// and a day with none cools it.
//
// Confronting a member costs more if the player cannot have held a clue against them. That is judged from the acts
// alone: an earlier search of a home holding a clue of one of the member's ties (each tie has one clue at either end)
// counts as holding it, whether or not the clue was picked up.

const DAY = 1440, MORNING = 7 * 60;

/** Talking to a member. */
export const CONFRONT = 2;
/** On top of that, where no search so far could have armed the player. */
export const UNARMED = 2;
/** Searching a home where a member lives. */
export const SEARCH_MEMBER = 2;
/** Talking to someone outside the ring who has a public link to a member. */
export const ASKING = 1;
/** Lost on a day with none of the above. */
export const COOLING = 3;
/** No more than this, so that a few quiet days always tell. */
export const MAX_HEAT = 40;
/** The heat at which the mood reaches steps 1, 2 and 3. */
export const MOOD_STEPS = [6, 20, 34] as const;

/** The most recent 07:00 at or before t. */
export function lastMorning(t: number): number {
  return Math.floor((t - MORNING) / DAY) * DAY + MORNING;
}

/** The heat at time t. `acts` are oldest first; those since the last 07:00 count for nothing yet. */
export function heatAt(city: City, pop: Population, ring: Ring, acts: Act[], t: number): number {
  const morning = lastMorning(t);
  const homeKey = (i: number): number => pop.homeKey[pop.plot[i]] + pop.dwelling[i];
  const memberHomes = new Set(ring.members.map(homeKey));
  const searched = new Set<number>();

  /** What one act adds; a search is remembered for the confrontations after it. */
  const cost = (a: Act): number => {
    if (a.kind === 'search') {
      const h = parseHomeArg(a.target);
      const p = h ? plotIndex(city, pop, h.plotId) : -1;
      if (!h || p < 0 || h.dwelling >= pop.homeKey[p + 1] - pop.homeKey[p]) return 0;
      const key = pop.homeKey[p] + h.dwelling;
      searched.add(key);
      return memberHomes.has(key) ? SEARCH_MEMBER : 0;
    }
    if (a.kind !== 'talk') return 0;
    const i = personIndex(city, pop, a.target);
    if (i < 0) return 0;
    if (!ring.level.has(i)) return ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret') ? ASKING : 0;
    const armed = ring.ties.some((x) => (x.lower === i || x.upper === i) && (searched.has(homeKey(x.lower)) || searched.has(homeKey(x.upper))));
    return armed ? CONFRONT : CONFRONT + UNARMED;
  };

  let heat = 0, k = 0;
  const past = acts.filter((a) => a.t < morning);
  // each whole day since the first 07:00 before the first act (day 1 00:00 to 07:00 cannot be acted in)
  for (let end = MORNING + DAY; end <= morning; end += DAY) {
    let added = 0;
    for (; k < past.length && past[k].t < end; k++) added += cost(past[k]);
    heat = added ? Math.min(MAX_HEAT, heat + added) : Math.max(0, heat - COOLING);
  }
  return heat;
}

export function moodStep(heat: number): 0 | 1 | 2 | 3 {
  return heat >= MOOD_STEPS[2] ? 3 : heat >= MOOD_STEPS[1] ? 2 : heat >= MOOD_STEPS[0] ? 1 : 0;
}
