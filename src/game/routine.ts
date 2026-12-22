import { deriveSeed } from '../core/rng';
import { OCC_INFANT, OCC_PUPIL, OCC_STUDENT, OCC_WORKER } from '../people/types';
import type { Population } from '../people/types';

// Where a person is at a given minute of game time (minutes since day 1 00:00; day 1 is a Monday). Nothing is stored:
// each person's habits are a hash of their index. Everyone is at home at night, from 23:00 to 07:00.

export type Whereabouts = 'home' | 'work' | 'school' | 'out';

const DAY = 1440;
const hour = (h: number): number => h * 60;

/** A fixed number in [0, n) for person i and one of their habits. */
const habit = (i: number, label: string, n: number): number => deriveSeed(i, `routine:${label}`) % n;

export function whereIs(pop: Population, i: number, t: number): Whereabouts {
  const dow = Math.floor(t / DAY) % 7, m = t % DAY;
  const occ = pop.occupation[i];
  if (occ === OCC_INFANT) return 'home';
  const works = occ === OCC_WORKER && pop.work[i] >= 0;
  const studies = occ === OCC_PUPIL || occ === OCC_STUDENT;
  if (!works && !studies) {
    // the retired and those not working: one two-hour outing a day, starting between 09:00 and 19:00
    const from = hour(9 + habit(i, 'outing', 11));
    return m >= from && m < from + hour(2) ? 'out' : 'home';
  }
  if (dow < 5) {
    if (works) {
      if (m >= hour(9) && m < hour(17)) return 'work';
      if (m >= hour(17) && m < hour(18)) return 'out';
    } else if (m >= hour(9) && m < hour(15) + 30) return 'school';
  } else if (occ !== OCC_PUPIL) {
    // weekends are at home but for a couple of hours between 10:00 and 18:00
    const from = hour(10 + habit(i, `weekend${dow}`, 7));
    if (m >= from && m < from + hour(2)) return 'out';
  }
  // one evening a week out, except for children at school
  return occ !== OCC_PUPIL && dow === habit(i, 'evening', 7) && m >= hour(18) && m < hour(23) ? 'out' : 'home';
}

/** When to try for this person at home or at work, as words for the player. */
export function usuallyIn(pop: Population, i: number, at: 'home' | 'work'): string {
  const occ = pop.occupation[i];
  const works = occ === OCC_WORKER && pop.work[i] >= 0;
  if (at === 'work') return works ? 'weekdays, nine to five' : 'never';
  return works || occ === OCC_PUPIL || occ === OCC_STUDENT ? 'weekday evenings and weekends' : 'most of the day';
}
