import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { OCC_INFANT, OCC_PUPIL, OCC_STUDENT, OCC_WORKER } from '../people/types';
import type { Population } from '../people/types';
import { awayExtra, skippedTown, slotAt } from './react';
import type { Ring } from './types';

// Where a person is at a given minute of game time (minutes since day 1 00:00; day 1 is a Monday). Nothing is stored:
// each person's habits are a hash of the city seed and their index.
// Everyone is at home at night, from 23:00 to 07:00. Adults also miss the odd early morning or evening, so that
// nobody's absence is proof of anything.

export type Whereabouts = 'home' | 'work' | 'school' | 'out';

const DAY = 1440;
const hour = (h: number): number => h * 60;

/** A fixed number in [0, n) for person i of this city and one of their habits. */
const habit = (city: City, i: number, label: string, n: number): number =>
  deriveSeed((deriveSeed(city.seed, 'routine') ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0, label) % n;

/** Where person i is; `react` is how an alarmed ring changes that for its members. */
export function whereIs(city: City, pop: Population, i: number, t: number, react?: { ring: Ring; step: number; since: number | null }): Whereabouts {
  if (react && skippedTown(react.ring, t, react.since) === i) return 'out';
  const at = habitually(city, pop, i, t);
  return at === 'home' && (occasionallyOut(city, pop, i, t) || (react && awayExtra(react.ring, i, react.step, t))) ? 'out' : at;
}

/** An adult's own absences: each has a rate of 1, 2 or 3 of the week's fourteen mornings and evenings. */
function occasionallyOut(city: City, pop: Population, i: number, t: number): boolean {
  const slot = slotAt(t);
  return slot !== null && pop.age[i] >= 18 && habit(city, i, `away:${Math.floor(t / DAY)}:${slot}`, 14) < 1 + habit(city, i, 'absences', 3);
}

/** The day of the week (0 is Monday) of person i's regular evening out, or null if they have none. */
export function eveningOf(city: City, pop: Population, i: number): number | null {
  const occ = pop.occupation[i];
  return occ === OCC_STUDENT || (occ === OCC_WORKER && pop.work[i] >= 0) ? habit(city, i, 'evening', 7) : null;
}

/** Is it an hour at which people are out for the evening? */
export const inEvening = (t: number): boolean => t % DAY >= hour(18) && t % DAY < hour(23);

function habitually(city: City, pop: Population, i: number, t: number): Whereabouts {
  const dow = Math.floor(t / DAY) % 7, m = t % DAY;
  const occ = pop.occupation[i];
  if (occ === OCC_INFANT) return 'home';
  const works = occ === OCC_WORKER && pop.work[i] >= 0;
  const studies = occ === OCC_PUPIL || occ === OCC_STUDENT;
  if (!works && !studies) {
    // the retired and those not working: one two-hour outing a day, starting between 09:00 and 19:00
    const from = hour(9 + habit(city, i, 'outing', 11));
    return m >= from && m < from + hour(2) ? 'out' : 'home';
  }
  if (dow < 5) {
    if (works) {
      if (m >= hour(9) && m < hour(17)) return 'work';
      if (m >= hour(17) && m < hour(18)) return 'out';
    } else if (m >= hour(9) && m < hour(15) + 30) return 'school';
  } else if (occ !== OCC_PUPIL) {
    // weekends are at home but for a couple of hours between 10:00 and 18:00
    const from = hour(10 + habit(city, i, `weekend${dow}`, 7));
    if (m >= from && m < from + hour(2)) return 'out';
  }
  // one evening a week out, except for children at school
  return dow === eveningOf(city, pop, i) && inEvening(t) ? 'out' : 'home';
}

/** When to try for this person at home or at work, as words for the player. */
export function usuallyIn(pop: Population, i: number, at: 'home' | 'work'): string {
  const occ = pop.occupation[i];
  const works = occ === OCC_WORKER && pop.work[i] >= 0;
  if (at === 'work') return works ? 'weekdays, nine to five' : 'never';
  if (occ === OCC_PUPIL || occ === OCC_STUDENT) return 'weekdays from 15:30, and weekends';
  return works ? 'weekday evenings and weekends' : 'most of the day';
}
