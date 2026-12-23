import { parseHomeArg } from '../homes/query';
import type { City } from '../model/types';
import { personIndex, plotIndex } from '../people/query';
import type { Population } from '../people/types';
import type { Act } from './protocol';
import { tieKind } from './ring';
import type { Ring } from './types';

// How alarmed the ring is: a pure function of the ring and of what the player had done by the last 07:00, never
// stored and never sent to the page. A day runs from 07:00 to 07:00.
//
// Heat must not test one person for membership: the mood would then move after talking to a member and not after
// talking to anyone else. So:
// - every talk and search adds a little, member or not: once a day for each home and kind, however many are asked;
// - what is added for a member, a member's home or someone linked to a member counts once a case for each;
// - every day cools by at least what one home can add in it, so however long one home is worked on, heat never passes
//   what it adds once: at most SEARCH_MEMBER, three members' CONFRONT + UNARMED (ring.ts puts no more on a plot) and
//   ASKING for each linked neighbour of theirs (a household is 8 at most: 19 in all). The first mood step is above that.
//
// Confronting a member costs more if the player cannot have held a clue against them. That is judged from the acts
// alone: an earlier search of a home holding a clue of one of the member's ties (each tie has one clue at either end)
// counts as holding it, whether or not the clue was picked up.
// TODO (slice 2, task 2): a `premises` act holds the clues moved to that workplace, so it counts as holding them.

const DAY = 1440, MORNING = 7 * 60;

/** Any talk or search. */
export const BASE = 1;
/** Talking to a member. */
export const CONFRONT = 2;
/** On top of that, where no search so far could have armed the player. */
export const UNARMED = 2;
/** Searching a home where a member lives. */
export const SEARCH_MEMBER = 2;
/** Talking to someone outside the ring who has a public link to a member. */
export const ASKING = 1;
/** Lost on a day with no talk or search. */
export const COOLING = 3;
/** Lost on a day with one: what a talk and a search at one home add, so that going back there adds nothing. */
export const BUSY_COOLING = 2 * BASE;
/** No more than this, so that a few quiet days always tell. */
export const MAX_HEAT = 48;
/** The heat at which the mood reaches steps 1, 2 and 3. */
export const MOOD_STEPS = [20, 28, 40] as const;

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
  /** What has had its once-a-case cost, and what has had its base today. */
  const counted = new Set<string>(), today = new Set<string>();

  /** `extra`, the first time in the case for this talk or search; base, the first time today for this kind and home. */
  const tally = (a: Act, home: number, extra: number): number => {
    let out = 0;
    const once = `${a.kind}|${a.target}`, daily = `${a.kind}|${home}`;
    if (extra && !counted.has(once)) { counted.add(once); out += extra; }
    if (!today.has(daily)) { today.add(daily); out += BASE; }
    return out;
  };

  /** What one act adds; a search is remembered for the confrontations after it. */
  const cost = (a: Act): number => {
    if (a.kind === 'search') {
      const h = parseHomeArg(a.target);
      const p = h ? plotIndex(city, pop, h.plotId) : -1;
      if (!h || p < 0 || h.dwelling >= pop.homeKey[p + 1] - pop.homeKey[p]) return 0;
      const key = pop.homeKey[p] + h.dwelling;
      searched.add(key);
      return tally(a, key, memberHomes.has(key) ? SEARCH_MEMBER : 0);
    }
    if (a.kind !== 'talk') return 0;
    const i = personIndex(city, pop, a.target);
    if (i < 0) return 0;
    let extra: number;
    if (!ring.level.has(i)) extra = ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret') ? ASKING : 0;
    else {
      const armed = ring.ties.some((x) => (x.lower === i || x.upper === i) && (searched.has(homeKey(x.lower)) || searched.has(homeKey(x.upper))));
      extra = armed ? CONFRONT : CONFRONT + UNARMED;
    }
    return tally(a, homeKey(i), extra);
  };

  let heat = 0, k = 0;
  const past = acts.filter((a) => a.t < morning);
  // each whole day since the first 07:00 before the first act (day 1 00:00 to 07:00 cannot be acted in)
  for (let end = MORNING + DAY; end <= morning; end += DAY) {
    let added = 0;
    today.clear();
    for (; k < past.length && past[k].t < end; k++) added += cost(past[k]);
    heat = Math.min(MAX_HEAT, Math.max(0, heat + added - (added ? BUSY_COOLING : COOLING)));
  }
  return heat;
}

export function moodStep(heat: number): 0 | 1 | 2 | 3 {
  return heat >= MOOD_STEPS[2] ? 3 : heat >= MOOD_STEPS[1] ? 2 : heat >= MOOD_STEPS[0] ? 1 : 0;
}
