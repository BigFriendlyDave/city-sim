import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { relativesOf } from '../people/family';
import type { RelKind } from '../people/family';
import { GIVEN_NAMES } from '../people/peoplenames';
import { dwellingLabel } from '../people/query';
import { personName } from '../people/register';
import { OCC_INFANT } from '../people/types';
import type { Population } from '../people/types';
import {
  ADDRESS_CLUES, BRUSHOFF_LINES, BUILDING_LINES, CHILD_LINES, CONFIRM_LINES, FIRM_CLUES, HOUSEMATE_LINES, LOWER_CLUES,
  NEAR_LINES, NEUTRAL_LINES, RELATIVE_LINES, WORKMATE_LINES,
} from './cluedata';
import { cluesMoved, type Reaction } from './react';
import { firmOf, tieKind } from './ring';
import type { Ring } from './types';

// What the player can get out of people and homes. Nothing is stored: every choice is a hash of the city seed, the
// case seed and what is being asked about. Each tie has two clues. The one in the lower member's home names the upper
// member only by first name and firm or address, and the player must find them; the one in the upper member's home
// names the lower member in full. A tie is proven when one of its ends is faced with one of its clues. One more clue, in
// the home of the one in charge, reads like the first sort but names someone outside the ring: it belongs to no tie.

export interface Testimony {
  from: number;
  text: string;
  names?: number /* person index: who an ordinary resident speaks of */;
  confirms?: { clue: string; tie: number /* index into ring.ties */ }[];
  how?: 'testimony';
}
export type ClueName =
  | { kind: 'person'; index: number }
  | { kind: 'firm'; first: string; business: number }
  | { kind: 'address'; first: string; plotIndex: number; dwelling: number };
export interface Clue { id: string; what: string; owner: number /* the member it belongs to */; names: ClueName; tie: number /* -1: the decoy */ }

/** How many in ten ordinary people with a link to a member will speak of it. */
const TALKATIVE = 7;
/** Nobody younger is questioned. */
const TALKING_AGE = 12;

/** An opaque id for the clue of this tie in the lower (`up`, naming upwards) or upper (`down`) member's home. */
const clueId = (ring: Ring, tie: number, way: 'up' | 'down'): string => deriveSeed((deriveSeed(ring.citySeed, 'clueid') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, `${tie}:${way}`).toString(36);

/** The decoy's id looks like any other. */
const decoyId = (ring: Ring): string => clueId(ring, -1, 'up');

/** The tie a clue belongs to and which way it points, or null for an unknown id. The decoy is `tie: -1`, naming upwards. */
function findClue(ring: Ring, id: string): { tie: number; way: 'up' | 'down' } | null {
  for (let tie = 0; tie < ring.ties.length; tie++) {
    for (const way of ['up', 'down'] as const) if (clueId(ring, tie, way) === id) return { tie, way };
  }
  return id === decoyId(ring) ? { tie: -1, way: 'up' } : null;
}

/** The tie (index into ring.ties) a clue belongs to, or -1 for the decoy and for an unknown id. */
export function tieOfClue(ring: Ring, id: string): number {
  return findClue(ring, id)?.tie ?? -1;
}

/** What a clue names, or null for an unknown id. */
export function clueNames(city: City, pop: Population, ring: Ring, id: string): ClueName | null {
  const found = findClue(ring, id);
  if (!found) return null;
  if (found.tie < 0) return indirect(city, pop, ring.decoy);
  const { lower, upper } = ring.ties[found.tie];
  return found.way === 'down' ? { kind: 'person', index: lower } : indirect(city, pop, upper);
}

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

/** What person i says. `heldClueIds` are the clues the player holds. */
export function talk(city: City, pop: Population, ring: Ring, i: number, heldClueIds: string[]): Testimony {
  const n = roll(city, ring, `talk:${i}`);
  // the line is picked by other bits than the chance of speaking
  const pick = n >>> 8;
  if (ring.level.has(i)) {
    const confirms: { clue: string; tie: number }[] = [];
    for (const clue of heldClueIds) {
      const found = findClue(ring, clue);
      if (found && found.tie >= 0 && (ring.ties[found.tie].lower === i || ring.ties[found.tie].upper === i)) confirms.push({ clue, tie: found.tie });
    }
    return confirms.length ? { from: i, text: choose(CONFIRM_LINES, pick), confirms, how: 'testimony' } : { from: i, text: choose(BRUSHOFF_LINES, pick) };
  }
  if (pop.age[i] < TALKING_AGE || pop.occupation[i] === OCC_INFANT) return { from: i, text: choose(CHILD_LINES, pick) };
  const linked = n % 10 < TALKATIVE ? ring.members.filter((m) => tieKind(city, pop, i, m) !== 'secret') : [];
  if (!linked.length) return { from: i, text: choose(roll(city, ring, `brush:${i}`) % 3 === 0 ? BRUSHOFF_LINES : NEUTRAL_LINES, pick) };
  const m = linked[pick % linked.length];
  return { from: i, text: gossip(pop, i, m, pick), names: m };
}

/** How a clue can point at person i without their surname: by their firm if that settles it, else by address. */
function indirect(city: City, pop: Population, i: number): ClueName {
  const first = GIVEN_NAMES[pop.given[i]], w = firmOf(city, pop, i);
  return w >= 0 ? { kind: 'firm', first, business: w } : { kind: 'address', first, plotIndex: pop.plot[i], dwelling: pop.dwelling[i] };
}

/** A clue that names person `of` only partly; `n` picks its wording. */
function partial(city: City, pop: Population, of: number, n: number): { what: string; names: ClueName } {
  const names = indirect(city, pop, of), first = GIVEN_NAMES[pop.given[of]];
  const what = names.kind === 'firm'
    ? choose(FIRM_CLUES, n).replace('{f}', first).replace('{b}', city.businesses[names.business].name)
    : choose(ADDRESS_CLUES, n).replace('{f}', first).replace('{a}', dwellingLabel(city.plots[pop.plot[of]], pop.dwelling[of]));
  return { what, names };
}

/**
 * The clues in one home: those planted for the ring members who live there, in the order of the ties. Under `react`,
 * those moved to work are not there.
 */
export function cluesAt(city: City, pop: Population, ring: Ring, plotIndex: number, dwelling: number, react?: Reaction): Clue[] {
  const here = (i: number): boolean => pop.plot[i] === plotIndex && pop.dwelling[i] === dwelling;
  const out: Clue[] = [];
  ring.ties.forEach((t, tie) => {
    if (here(t.lower)) out.push({ id: clueId(ring, tie, 'up'), ...partial(city, pop, t.upper, roll(city, ring, `clue:${tie}`)), owner: t.lower, tie });
    if (here(t.upper)) {
      const n = roll(city, ring, `lower:${tie}`);
      out.push({ id: clueId(ring, tie, 'down'), what: choose(LOWER_CLUES, n).replace('{p}', personName(pop, t.lower)), owner: t.upper, names: { kind: 'person', index: t.lower }, tie });
    }
  });
  if (here(ring.boss)) {
    const n = roll(city, ring, 'decoy');
    // anywhere among the others, not always last
    out.splice((n >>> 8) % (out.length + 1), 0, { id: decoyId(ring), ...partial(city, pop, ring.decoy, n), owner: ring.boss, tie: -1 });
  }
  return react ? out.filter((c) => !cluesMoved(pop, ring, c.owner, react)) : out;
}

/** The clues the members working at business b have moved there. */
export function cluesAtWork(city: City, pop: Population, ring: Ring, businessIndex: number, react: Reaction): Clue[] {
  return ring.members.filter((i) => pop.work[i] === businessIndex && cluesMoved(pop, ring, i, react))
    .flatMap((i) => cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]).filter((c) => c.owner === i));
}

/**
 * The person a clue means, or null if the player cannot tell yet. A full name says who at once. A first name with a
 * firm or address needs that person among `seenPeople`: those the player has seen on that staff list or at that
 * address (the caller passes only those).
 */
export function identify(pop: Population, ring: Ring, clue: string, seenPeople: number[]): number | null {
  const found = findClue(ring, clue);
  if (!found) return null;
  if (found.way === 'down') return ring.ties[found.tie].lower;
  const meant = found.tie < 0 ? ring.decoy : ring.ties[found.tie].upper;
  return seenPeople.includes(meant) ? meant : null;
}

/** May the player search this home? Only if the case-file person or someone they have identified lives there. */
export function hasCause(pop: Population, ring: Ring, plotIndex: number, dwelling: number, identified: number[]): boolean {
  const here = (i: number): boolean => pop.plot[i] === plotIndex && pop.dwelling[i] === dwelling;
  return here(ring.start) || identified.some(here);
}
