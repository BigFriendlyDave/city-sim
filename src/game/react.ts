import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import type { Population } from '../people/types';
import { alarmAt, moodStep } from './heat';
import type { Act } from './protocol';
import type { Ring } from './types';

// What the ring does about the detective: pure functions of the ring, the history and the time. Everything comes from
// what was done before the last 07:00, so nothing changes in answer to the action that caused it.

const DAY = 1440;
/** A case runs out on day 10 at 23:00. */
export const ENDS_AT = 9 * DAY + 23 * 60;
/** Whoever leaves town is back at least this long before the case runs out. */
const BACK_BY = ENDS_AT - 3 * DAY;

export interface Reaction {
  /** The mood step now. */
  step: 0 | 1 | 2 | 3;
  /** The first 07:00 at step 2 or more, when members move their clues to work; they stay there however things cool. */
  movedAt: number | null;
  /** The first 07:00 at step 3, when one member leaves town. */
  since: number | null;
  /** The homes (keys as pop.homeKey plus dwelling) searched before `movedAt`: their clues stay. */
  kept: ReadonlySet<number>;
}

export function reactionAt(city: City, pop: Population, ring: Ring, acts: Act[], t: number): Reaction {
  const { heat, movedAt, since, kept } = alarmAt(city, pop, ring, acts, t);
  return { step: moodStep(heat), movedAt, since, kept };
}

/** A fixed uint32 for one question in one case. */
const roll = (ring: Ring, label: string): number =>
  deriveSeed((deriveSeed(ring.citySeed, 'react') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, label);

/** The stretch of the day in which people can be unexpectedly out: 07:00 to 09:00, or 18:00 to 23:00. */
export function slotAt(t: number): 'morning' | 'evening' | null {
  const m = t % DAY;
  return m >= 7 * 60 && m < 9 * 60 ? 'morning' : m >= 18 * 60 && m < 23 * 60 ? 'evening' : null;
}

/**
 * On how many mornings and evenings in fourteen a member stays out on top of their own absences (see routine.ts), by
 * mood step. Low enough that a member is never much more than three and a half times as likely to be out as anyone.
 */
const OUT_IN_FOURTEEN = [0, 2, 5, 6] as const;

/** Is member i kept out by the ring's alarm at a time they would otherwise be home? */
export function awayExtra(ring: Ring, i: number, step: number, t: number): boolean {
  if (!ring.level.has(i)) return false;
  const slot = slotAt(t);
  return slot !== null && roll(ring, `out:${i}:${Math.floor(t / DAY)}:${slot}`) % 14 < OUT_IN_FOURTEEN[step];
}

/** Has member i moved the clues in their home to where they work? */
export function cluesMoved(pop: Population, ring: Ring, i: number, react: Reaction): boolean {
  return react.movedAt !== null && ring.level.has(i) && pop.work[i] >= 0 && !react.kept.has(pop.homeKey[pop.plot[i]] + pop.dwelling[i]);
}

/**
 * The member out of town at time t, or null. One member, never the one in charge, goes for two or three days from
 * `since`, and not at all if even two would not have them back in time.
 */
export function skippedTown(ring: Ring, t: number, since: number | null): number | null {
  if (since === null || t < since) return null;
  const others = ring.members.filter((i) => i !== ring.boss);
  let length = (2 + (roll(ring, 'days') % 2)) * DAY;
  if (since + length > BACK_BY) length = 2 * DAY;
  if (since + length > BACK_BY || t >= since + length) return null;
  return others[roll(ring, 'skip') % others.length];
}
