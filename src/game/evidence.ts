import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { relativesOf } from '../people/family';
import type { RelKind } from '../people/family';
import { GIVEN_NAMES } from '../people/peoplenames';
import { isReal } from '../gen/names';
import { dwellingLabel } from '../people/query';
import { personName } from '../people/register';
import { OCC_INFANT } from '../people/types';
import type { Population } from '../people/types';
import {
  ADDRESS_CLUES, BRUSHOFF_LINES, BUILDING_LINES, CHILD_LINES, CONFIRM_LINES, DENIAL_HOME_LINES, DENIAL_WORK_LINES,
  FIRM_CLUES, HOUSEMATE_LINES, LIE_LINES, LOWER_CLUES, NEAR_LINES, NEUTRAL_LINES, RELATIVE_LINES, WORKMATE_LINES,
} from './cluedata';
import { cluesMoved, type Reaction } from './react';
import { firmOf, linksOf, tieKind } from './ring';
import type { Ring } from './types';

// What the player can get out of people and homes. Nothing is stored: every choice is a hash of the city seed, the
// case seed and what is being asked about. Each tie has two clues. The one in the lower member's home names the upper
// member only by first name and firm or address, and the player must find them; the one in the upper member's home
// names the lower member in full. A tie is proven when one of its ends is faced with one of its clues. One more clue, in
// the home of the one in charge, reads like the first sort but names someone outside the ring: it belongs to no tie.

export interface Testimony {
  from: number;
  text: string;
  names?: number /* person index: who is spoken of, in gossip or in a lie */;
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
/** How many in ten members lie, by mood step. */
const LIE_IN_TEN = [2, 4, 5, 7] as const;
/** Nobody younger is named in a lie. */
const ADULT = 18;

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

const lieTargets = new WeakMap<Ring, Map<number, number | null>>();

/**
 * Whom this member points at when they lie: an adult with a public link to them, on another plot, who is neither in the
 * ring nor the decoy and lives with nobody who is, so that following the lie leads nowhere. Null if there is none.
 */
export function lieTarget(city: City, pop: Population, ring: Ring, member: number): number | null {
  let known = lieTargets.get(ring);
  if (!known) lieTargets.set(ring, (known = new Map()));
  let target = known.get(member);
  if (target !== undefined) return target;
  const homes = new Set(ring.members.map((i) => pop.homeKey[pop.plot[i]] + pop.dwelling[i]));
  const names = new Set(ring.members.map((i) => personName(pop, i)));
  const may = (i: number): boolean =>
    pop.age[i] >= ADULT && !ring.level.has(i) && i !== ring.decoy && pop.plot[i] !== pop.plot[member]
    && !homes.has(pop.homeKey[pop.plot[i]] + pop.dwelling[i]) && !names.has(personName(pop, i)) && !isReal(personName(pop, i));
  const links = linksOf(city, pop, member);
  // a kind of link first, so that the many neighbours do not crowd out the rest
  const open = [links.relative, links.workmate, links.neighbour].map((l) => l.filter(may)).filter((l) => l.length);
  const n = roll(city, ring, `liar:${member}`);
  const from = open.length ? open[n % open.length] : null;
  target = from ? from[(n >>> 8) % from.length] : null;
  known.set(member, target);
  return target;
}

/** Whom this member lies about at this mood step, or null. One who lies at a step lies at every step above it. */
function lieOf(city: City, pop: Population, ring: Ring, member: number, step: number): number | null {
  return roll(city, ring, `lie:${member}`) % 10 < LIE_IN_TEN[step] ? lieTarget(city, pop, ring, member) : null;
}

/** The held clues that belong to a tie. Each is looked up once: an id is a hash, found only by trying them all. */
function heldTies(ring: Ring, heldClueIds: string[]): { clue: string; tie: number }[] {
  const out: { clue: string; tie: number }[] = [];
  for (const clue of heldClueIds) {
    const found = findClue(ring, clue);
    if (found && found.tie >= 0) out.push({ clue, tie: found.tie });
  }
  return out;
}

const endOf = (ring: Ring, tie: number, i: number): boolean => ring.ties[tie].lower === i || ring.ties[tie].upper === i;

/**
 * Has the player the means to have been told a lie about person i? Judged at the top step, so that the denial does not
 * go away when the alarm cools after the lie was told.
 */
function liedAbout(city: City, pop: Population, ring: Ring, i: number, heldClueIds: string[]): boolean {
  const held = heldTies(ring, heldClueIds);
  return ring.members.some((m) => held.some((h) => endOf(ring, h.tie, m)) && lieOf(city, pop, ring, m, LIE_IN_TEN.length - 1) === i);
}

/** A denial with something the player can check: where they work, else the street they live on. */
function denial(city: City, pop: Population, i: number, n: number): string {
  const w = pop.work[i];
  return w >= 0 && !isReal(city.businesses[w].name)
    ? choose(DENIAL_WORK_LINES, n).replace('{b}', city.businesses[w].name)
    : choose(DENIAL_HOME_LINES, n).replace('{s}', city.plots[pop.plot[i]].address.street);
}

/** What person i says. `heldClueIds` are the clues the player holds; `step` is the mood step, 0 to 3. */
export function talk(city: City, pop: Population, ring: Ring, i: number, heldClueIds: string[], step = 0): Testimony {
  const n = roll(city, ring, `talk:${i}`);
  // the line is picked by other bits than the chance of speaking
  const pick = n >>> 8;
  /** Chat with nothing held: word of a member they have a public link to, or nothing much. */
  const chat = (quiet: readonly string[]): Testimony => {
    const linked = n % 10 < TALKATIVE ? ring.members.filter((m) => m !== i && tieKind(city, pop, i, m) !== 'secret') : [];
    if (!linked.length) return { from: i, text: choose(quiet, pick) };
    const m = linked[pick % linked.length];
    return { from: i, text: gossip(pop, i, m, pick), names: m };
  };
  if (ring.level.has(i)) {
    const confirms = heldTies(ring, heldClueIds).filter((h) => endOf(ring, h.tie, i));
    if (!confirms.length) return roll(city, ring, `chat:${i}`) % 3 === 0 ? chat(NEUTRAL_LINES) : { from: i, text: choose(BRUSHOFF_LINES, pick) };
    const lie = lieOf(city, pop, ring, i, step);
    return lie === null
      ? { from: i, text: choose(CONFIRM_LINES, pick), confirms, how: 'testimony' }
      : { from: i, text: choose(LIE_LINES, pick).replace('{p}', personName(pop, lie)), names: lie, confirms, how: 'testimony' };
  }
  if (pop.age[i] < TALKING_AGE || pop.occupation[i] === OCC_INFANT) return { from: i, text: choose(CHILD_LINES, pick) };
  if (liedAbout(city, pop, ring, i, heldClueIds)) return { from: i, text: denial(city, pop, i, pick) };
  return chat(roll(city, ring, `brush:${i}`) % 3 === 0 ? BRUSHOFF_LINES : NEUTRAL_LINES);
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
