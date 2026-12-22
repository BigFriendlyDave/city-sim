import type { City } from '../model/types';
import { homeView } from '../homes/query';
import { dwellingLabel, personIndex, plotIndex, staffList } from '../people/query';
import { personId, personName } from '../people/register';
import type { Population } from '../people/types';
import { MOOD_LINES } from './cluedata';
import { cluesAt, clueNames, hasCause, identify, talk, tieOfClue, type ClueName } from './evidence';
import { heatAt, moodStep } from './heat';
import type {
  Act, CaseFile, ClueNote, DebugRing, GameAction, Identified, Named, SearchAnswer, StaffAnswer, TalkAnswer, Verdict, WhoAnswer,
} from './protocol';
import { usuallyIn, whereIs } from './routine';
import type { Ring } from './types';

// The worker's side of a case: each of the player's actions, answered with only what that action earns.

const DAY = 1440;
/** Day 1 09:00. */
const STARTS_AT = 9 * 60;
/** Day 10 23:00. */
const ENDS_AT = 9 * DAY + 23 * 60;

const named = (city: City, pop: Population, i: number): Named =>
  ({ id: personId(city, pop, i), name: personName(pop, i), plotId: city.plots[pop.plot[i]].id });

export function caseFile(city: City, pop: Population, ring: Ring): CaseFile {
  const i = ring.start;
  return {
    caseSeed: ring.caseSeed, startsAt: STARTS_AT, endsAt: ENDS_AT,
    start: { ...named(city, pop, i), label: dwellingLabel(city.plots[pop.plot[i]], pop.dwelling[i]) },
  };
}

/**
 * Which held clues this answer lets the player pin on someone. `shownFor` gives the people it showed that could answer
 * a clue of that kind: each kind is settled only in its own way, and only by those in the answer.
 */
function identified(city: City, pop: Population, ring: Ring, held: string[], shownFor: (names: ClueName) => number[]): Identified[] {
  const out: Identified[] = [];
  for (const clueId of held) {
    const names = clueNames(city, pop, ring, clueId);
    if (!names) continue;
    const shown = shownFor(names);
    const i = identify(pop, ring, clueId, shown);
    if (i !== null && shown.includes(i)) out.push({ clueId, person: named(city, pop, i) });
  }
  return out;
}

/** The staff of every business, and the businesses on every plot. */
interface Works { staff: number[][]; atPlot: Map<string, number[]> }
const worksIndexes = new WeakMap<Population, Works>();
function worksOf(city: City, pop: Population): Works {
  let c = worksIndexes.get(pop);
  if (!c) {
    c = { staff: city.businesses.map(() => []), atPlot: new Map() };
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) c.staff[pop.work[i]].push(i);
    for (let b = 0; b < city.businesses.length; b++) {
      const l = c.atPlot.get(city.businesses[b].plotId);
      if (l) l.push(b); else c.atPlot.set(city.businesses[b].plotId, [b]);
    }
    worksIndexes.set(pop, c);
  }
  return c;
}

function who(city: City, pop: Population, ring: Ring, plotId: string, t: number, held: string[]): Omit<WhoAnswer, 'mood'> {
  const pi = plotIndex(city, pop, plotId);
  if (pi < 0) throw new Error(`no such plot ${plotId}`);
  // those seen in each dwelling, and at work for each name of firm
  const inHome: number[][] = [], atFirm = new Map<string, number[]>();
  const listed = (i: number, shown: number[]): { id: string; name: string } => { shown.push(i); return { id: personId(city, pop, i), name: personName(pop, i) }; };
  const homes: WhoAnswer['homes'] = [];
  for (let k = pop.homeKey[pi]; k < pop.homeKey[pi + 1]; k++) {
    const people: { id: string; name: string }[] = [], lines = new Set<string>(), shown: number[] = [];
    inHome.push(shown);
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) {
      if (whereIs(city, pop, i, t) === 'home') people.push(listed(i, shown));
      else lines.add(usuallyIn(pop, i, 'home'));
    }
    const dwelling = k - pop.homeKey[pi];
    homes.push({ dwelling, label: dwellingLabel(city.plots[pi], dwelling), people, usuallyIn: people.length ? [] : [...lines] });
  }
  const { staff, atPlot } = worksOf(city, pop);
  const works = (atPlot.get(plotId) ?? []).map((b) => {
    const name = city.businesses[b].name;
    let shown = atFirm.get(name);
    if (!shown) atFirm.set(name, (shown = []));
    const people = staff[b].filter((i) => whereIs(city, pop, i, t) === 'work').map((i) => listed(i, shown));
    const lines = people.length ? [] : [...new Set(staff[b].map((i) => usuallyIn(pop, i, 'work')).filter((l) => l !== 'never'))];
    return { businessId: city.businesses[b].id, name, people, usuallyIn: lines };
  });
  const shownFor = (n: ClueName): number[] =>
    n.kind === 'firm' ? atFirm.get(city.businesses[n.business].name) ?? []
      : n.kind === 'address' && n.plotIndex === pi ? inHome[n.dwelling] ?? [] : [];
  return { homes, works, identified: identified(city, pop, ring, held, shownFor) };
}

/** The whole list, however long: a member past a cut-off could never be picked out. */
function staff(city: City, pop: Population, ring: Ring, businessId: string, held: string[]): Omit<StaffAnswer, 'mood'> {
  const list = staffList(city, pop, businessId, pop.count);
  const name = city.businesses.find((b) => b.id === businessId)?.name;
  const shown = list.people.map((p) => personIndex(city, pop, p.id));
  // a firm clue gives only the firm's name: the list of any business so called will do
  const shownFor = (n: ClueName): number[] => (n.kind === 'firm' && city.businesses[n.business].name === name ? shown : []);
  return { ...list, identified: identified(city, pop, ring, held, shownFor) };
}

function say(city: City, pop: Population, ring: Ring, id: string, held: string[]): Omit<TalkAnswer, 'mood'> {
  const i = personIndex(city, pop, id);
  if (i < 0) throw new Error(`no such person ${id}`);
  const t = talk(city, pop, ring, i, held);
  return {
    from: named(city, pop, i), text: t.text,
    names: t.names === undefined ? null : named(city, pop, t.names),
    confirms: (t.confirms ?? []).map((c) => c.clue),
  };
}

/** A search answer but for the mood. */
type Found = SearchAnswer extends infer A ? (A extends unknown ? Omit<A, 'mood'> : never) : never;

function search(city: City, pop: Population, ring: Ring, plotId: string, dwelling: number, known: string[]): Found {
  const view = homeView(city, pop, plotId, dwelling);
  if (!view) return { refused: 'There is no such home.' };
  const pi = plotIndex(city, pop, plotId);
  const indices = known.map((id) => personIndex(city, pop, id)).filter((i) => i >= 0);
  if (!hasCause(pop, ring, pi, dwelling, indices)) return { refused: 'You have no cause to search here: nothing you know points at anyone who lives in this home.' };
  const things: (typeof view.things[number] & { clue?: string })[] = [...view.things];
  const clues: ClueNote[] = cluesAt(city, pop, ring, pi, dwelling).map((c) => {
    const names = c.names;
    const owner = c.owner;
    const room = (view.rooms.find((r) => r.sleeps.includes(owner)) ?? view.rooms[0]).id;
    // among their things, not at the end of the list
    const at = things.findIndex((x) => x.room === room);
    things.splice(at < 0 ? things.length : at + 1, 0, { room, what: c.what, owner, clue: c.id });
    return {
      id: c.id, what: c.what, owner: named(city, pop, owner),
      about: names.kind === 'person' ? named(city, pop, names.index) : null,
      firm: names.kind === 'firm' ? city.businesses[names.business].name : null,
      address: names.kind === 'address'
        ? { plotId: city.plots[names.plotIndex].id, dwelling: names.dwelling, label: dwellingLabel(city.plots[names.plotIndex], names.dwelling) }
        : null,
    };
  });
  return { ...view, things, clues };
}

/**
 * Wins if `chain` runs from the case file's person to the accused, each step a tie with a confirmed clue, and the
 * accused is in charge. The chain is judged first, so a failed one says nothing about who that is.
 */
function accuse(city: City, pop: Population, ring: Ring, id: string, chain: string[], confirmedClues: string[]): Verdict {
  const accused = personIndex(city, pop, id);
  const steps = chain.map((c) => personIndex(city, pop, c));
  const proven = new Set(confirmedClues.map((c) => tieOfClue(ring, c)));
  const tied = (a: number, b: number): boolean =>
    ring.ties.some((t, k) => proven.has(k) && ((t.lower === a && t.upper === b) || (t.upper === a && t.lower === b)));
  const holds = steps[0] === ring.start && steps[steps.length - 1] === accused && steps.every((s, k) => k === 0 || tied(steps[k - 1], s));
  if (!holds) return { won: false, reason: 'Your proof does not hold: every link from your first contact to the accused must be a tie you have proven.' };
  if (accused !== ring.boss) return { won: false, reason: 'The links hold, but the accused is not the one in charge.' };
  return { won: true, reason: 'The links hold all the way to the one in charge.' };
}

/** A shortest chain up the ties from the start to the boss (for the end-to-end test). */
function debugRing(city: City, pop: Population, ring: Ring): DebugRing {
  const below = new Map<number, number>([[ring.start, -1]]);
  for (const i of below.keys()) for (const t of ring.ties) if (t.lower === i && !below.has(t.upper)) below.set(t.upper, i);
  const chain: DebugRing['chain'] = [];
  for (let i = ring.boss; i >= 0; i = below.get(i)!) chain.unshift({ ...named(city, pop, i), dwelling: pop.dwelling[i] });
  return { chain };
}

/** Answer any action but `newCase`, which the worker handles by building the ring. */
export function play(city: City, pop: Population, ring: Ring, a: Exclude<GameAction, { kind: 'newCase' }>): unknown {
  // from the history up to last night alone, so it says nothing of the action being answered
  const mood = (at: { t: number; acts: Act[] }): string => MOOD_LINES[moodStep(heatAt(city, pop, ring, at.acts, at.t))];
  switch (a.kind) {
    case 'who': return { ...who(city, pop, ring, a.plotId, a.t, a.held), mood: mood(a) };
    case 'talk': return { ...say(city, pop, ring, a.personId, a.held), mood: mood(a) };
    case 'search': return { ...search(city, pop, ring, a.plotId, a.dwelling, a.identified), mood: mood(a) };
    case 'staff': return { ...staff(city, pop, ring, a.businessId, a.held), mood: mood(a) };
    case 'debugRing': return debugRing(city, pop, ring);
    case 'accuse': return accuse(city, pop, ring, a.personId, a.chain, a.confirmedClues);
    default: throw new Error(`unknown game action ${String((a as { kind: unknown }).kind)}`);
  }
}
