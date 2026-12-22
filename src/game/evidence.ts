import { deriveSeed } from '../core/rng';
import { isReal } from '../gen/names';
import type { City } from '../model/types';
import { relativesOf } from '../people/family';
import type { RelKind } from '../people/family';
import { personName } from '../people/register';
import type { Population } from '../people/types';
import {
  BOSS_LINES, BUILDING_LINES, BUSINESS_CLUES, CLAM_LINES, HOUSEMATE_LINES, LOWER_CLUES, NEAR_LINES, NEUTRAL_LINES,
  RELATIVE_LINES, REVEAL_LINES, SECOND_CLUES, UPPER_CLUES, WORKMATE_LINES,
} from './cluedata';
import { tieKind } from './ring';
import type { Ring } from './types';

// What the player can get out of people and homes. Nothing is stored: every choice is a hash of the city seed, the
// case seed and what is being asked about. Every tie has a clue naming the upper member in the lower member's home,
// so the chain to the person in charge can always be followed by searching; other clues are extras.

export interface Testimony { from: number; text: string; names?: number /* person index */; tie?: number /* index into ring.ties */ }
export interface Clue { what: string; names: { kind: 'person' | 'business'; index: number }; tie: number }

/** How many in ten ordinary people with a link to a member will speak of it. */
const TALKATIVE = 7;
/** One tie in this many also leaves a clue naming the lower member in the upper member's home. */
const LOWER_ONE_IN = 3;

/** A fixed uint32 for one question in one case. */
const roll = (city: City, ring: Ring, label: string): number =>
  deriveSeed((deriveSeed(city.seed, 'evidence') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, label);

const choose = (lines: readonly string[], n: number): string => lines[n % lines.length];

const RELATION: Record<RelKind, readonly [string, string]> = { parent: ['mum', 'dad'], child: ['daughter', 'son'], sibling: ['sister', 'brother'] };

/** What an ordinary person says of a ring member they have a public link to, worded by the link. */
function gossip(pop: Population, i: number, m: number, n: number): string {
  const rel = relativesOf(pop, i).find((r) => r.i === m);
  const lines = rel ? RELATIVE_LINES
    : pop.work[i] >= 0 && pop.work[i] === pop.work[m] ? WORKMATE_LINES
      : pop.plot[i] !== pop.plot[m] ? NEAR_LINES
        : pop.dwelling[i] === pop.dwelling[m] ? HOUSEMATE_LINES : BUILDING_LINES;
  const line = choose(lines, n).replace('{p}', personName(pop, m));
  return rel ? line.replace('{r}', RELATION[rel.kind][pop.sex[m] ? 1 : 0]) : line;
}

/** What person i says. `shown` holds the people named by clues the player holds. */
export function talk(city: City, pop: Population, ring: Ring, i: number, shown: number[]): Testimony {
  const n = roll(city, ring, `talk:${i}`);
  // the line is picked by other bits than the chance of speaking
  const pick = n >>> 8;
  if (ring.level.has(i)) {
    if (!shown.includes(i)) return { from: i, text: choose(CLAM_LINES, pick) };
    const tie = ring.ties.findIndex((t) => t.lower === i);
    if (tie < 0) return { from: i, text: choose(BOSS_LINES, pick) };
    const up = ring.ties[tie].upper;
    return { from: i, text: choose(REVEAL_LINES, pick).replace('{p}', personName(pop, up)), names: up, tie };
  }
  const linked = n % 10 < TALKATIVE ? ring.members.filter((m) => tieKind(city, pop, i, m) !== 'secret') : [];
  if (!linked.length) return { from: i, text: choose(NEUTRAL_LINES, pick) };
  const m = linked[pick % linked.length];
  return { from: i, text: gossip(pop, i, m, pick), names: m };
}

/** The clues in one home: those planted for the ring members who live there, in the order of the ties. */
export function cluesAt(city: City, pop: Population, ring: Ring, plotIndex: number, dwelling: number): Clue[] {
  const here = (i: number): boolean => pop.plot[i] === plotIndex && pop.dwelling[i] === dwelling;
  const out: Clue[] = [];
  ring.ties.forEach((t, tie) => {
    const person = (lines: readonly string[], i: number, n: number): Clue =>
      ({ what: choose(lines, n).replace('{p}', personName(pop, i)), names: { kind: 'person', index: i }, tie });
    if (here(t.lower)) {
      const n = roll(city, ring, `clue:${tie}`);
      out.push(person(UPPER_CLUES, t.upper, n));
      if (t.kind === 'secret') {
        const w = pop.work[t.upper];
        out.push(w >= 0 && !isReal(city.businesses[w].name)
          ? { what: choose(BUSINESS_CLUES, n >>> 8).replace('{b}', city.businesses[w].name), names: { kind: 'business', index: w }, tie }
          : person(SECOND_CLUES, t.upper, n >>> 8));
      }
    }
    if (here(t.upper)) {
      const n = roll(city, ring, `lower:${tie}`);
      if (n % LOWER_ONE_IN === 0) out.push(person(LOWER_CLUES, t.lower, n >>> 8));
    }
  });
  return out;
}

/** May the player search this home? Only if someone they have heard of lives there. */
export function hasCause(pop: Population, plotIndex: number, dwelling: number, known: number[]): boolean {
  return known.some((i) => pop.plot[i] === plotIndex && pop.dwelling[i] === dwelling);
}
