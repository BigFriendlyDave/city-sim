import { dist } from '../core/geom';
import type { City } from '../model/types';
import { homeView } from '../homes/query';
import { dwellingLabel, personIndex, plotIndex, staffList } from '../people/query';
import { personId, personName } from '../people/register';
import type { Population } from '../people/types';
import { carById } from '../street/cars';
import { GONE_LINE, MOOD_LINES, TAKEN_LINES } from './cluedata';
import { byCar, front, keeperOf } from './cars';
import { DAYS, WHEN, carSpokenOf, cluesAt, cluesAtWork, clueNames, hasCause, identify, talk, tieOfClue, type Clue, type ClueName } from './evidence';
import { ENDS_AT, reactionAt, skippedTown, type Reaction } from './react';
import type {
  Act, CaseFile, ClueNote, DebugRing, GameAction, Identified, Named, PlateAnswer, SearchAnswer, StaffAnswer, TalkAnswer, Verdict, WhoAnswer,
} from './protocol';
import { inEvening, usuallyIn, whereIs } from './routine';
import { parkedIn, standsAt, visitOf } from './traffic';
import type { Ring } from './types';
import { worksOf } from './works';

// The worker's side of a case: each of the player's actions, answered with only what that action earns.

/** Day 1 09:00. */
const STARTS_AT = 9 * 60;
/** A car this near someone's home of an evening may be calling on them (m). */
const CALLING = 150;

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

function who(city: City, pop: Population, ring: Ring, plotId: string, t: number, held: string[], react: Reaction): Omit<WhoAnswer, 'mood'> {
  const pi = plotIndex(city, pop, plotId);
  if (pi < 0) throw new Error(`no such plot ${plotId}`);
  // those seen in each dwelling, and at work for each name of firm
  const inHome: number[][] = [], atFirm = new Map<string, number[]>();
  const listed = (i: number, shown: number[]): { id: string; name: string } => { shown.push(i); return { id: personId(city, pop, i), name: personName(pop, i) }; };
  const homes: WhoAnswer['homes'] = [];
  const now = { ring, step: react.step, since: react.since };
  const gone = skippedTown(ring, t, react.since);
  /** When to come back, where nobody is; and word of whoever of `all` has left town, whoever else is in. */
  const hints = (all: number[], people: unknown[], at: 'home' | 'work'): string[] => [
    ...(people.length ? [] : new Set(all.filter((i) => i !== gone).map((i) => usuallyIn(pop, i, at)).filter((l) => l !== 'never'))),
    ...(all.some((i) => i === gone) ? [GONE_LINE] : []),
  ];
  for (let k = pop.homeKey[pi]; k < pop.homeKey[pi + 1]; k++) {
    const shown: number[] = [];
    inHome.push(shown);
    const all = Array.from({ length: pop.homeStart[k + 1] - pop.homeStart[k] }, (_, n) => pop.homeStart[k] + n);
    const people = all.filter((i) => whereIs(city, pop, i, t, now) === 'home').map((i) => listed(i, shown));
    const dwelling = k - pop.homeKey[pi];
    homes.push({ dwelling, label: dwellingLabel(city.plots[pi], dwelling), people, usuallyIn: hints(all, people, 'home') });
  }
  const { staff, atPlot } = worksOf(city, pop);
  const works = (atPlot.get(plotId) ?? []).map((b) => {
    const name = city.businesses[b].name;
    let shown = atFirm.get(name);
    if (!shown) atFirm.set(name, (shown = []));
    const people = staff[b].filter((i) => whereIs(city, pop, i, t, now) === 'work').map((i) => listed(i, shown));
    return { businessId: city.businesses[b].id, name, people, usuallyIn: hints(staff[b], people, 'work') };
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

function say(
  city: City, pop: Population, ring: Ring, id: string, held: string[], step: number, acts: Act[], stepAt?: (t: number) => number,
): Omit<TalkAnswer, 'mood'> {
  const i = personIndex(city, pop, id);
  if (i < 0) throw new Error(`no such person ${id}`);
  const t = talk(city, pop, ring, i, held, step, acts, stepAt);
  return {
    from: named(city, pop, i), text: t.text,
    names: t.names === undefined ? null : named(city, pop, t.names),
    car: !t.spot ? null : {
      words: t.spot.car.words, ends: t.spot.ends, street: t.spot.street, near: t.spot.near, plotId: t.spot.plotId,
      when: t.day === undefined ? WHEN[t.spot.when] : `${DAYS[t.day]} evenings`,
    },
    confirms: (t.confirms ?? []).map((c) => c.clue),
  };
}

type Moodless<A> = A extends unknown ? Omit<A, 'mood'> : never;
/** A search answer but for the mood. */
type Found = Moodless<SearchAnswer>;

/** A clue as the player is told of it. */
function noteOf(city: City, pop: Population, c: Clue): ClueNote {
  const names = c.names;
  return {
    id: c.id, what: c.what, owner: named(city, pop, c.owner),
    about: names.kind === 'person' ? named(city, pop, names.index) : null,
    firm: names.kind === 'firm' ? city.businesses[names.business].name : null,
    address: names.kind === 'address'
      ? { plotId: city.plots[names.plotIndex].id, dwelling: names.dwelling, label: dwellingLabel(city.plots[names.plotIndex], names.dwelling) }
      : null,
    car: names.kind === 'car' ? { words: names.spot.car.words, ends: names.spot.ends, street: names.spot.street, near: names.spot.near, plotId: names.spot.plotId, when: names.spot.when,
      other: names.other && { street: names.other.street, near: names.other.near, plotId: names.other.plotId } } : null,
  };
}

function search(city: City, pop: Population, ring: Ring, plotId: string, dwelling: number, known: string[], react: Reaction): Found {
  const view = homeView(city, pop, plotId, dwelling);
  if (!view) return { refused: 'There is no such home.' };
  const pi = plotIndex(city, pop, plotId);
  const indices = known.map((id) => personIndex(city, pop, id)).filter((i) => i >= 0);
  if (!hasCause(pop, ring, pi, dwelling, indices)) return { refused: 'You have no cause to search here: nothing you know points at anyone who lives in this home.' };
  const things: (typeof view.things[number] & { clue?: string; taken?: true })[] = [...view.things];
  const roomOf = (owner: number): string => (view.rooms.find((r) => r.sleeps.includes(owner)) ?? view.rooms[0]).id;
  /** Among their things, not at the end of the list. */
  const put = (thing: (typeof things)[number]): void => {
    const at = things.findIndex((x) => x.room === thing.room);
    things.splice(at < 0 ? things.length : at + 1, 0, thing);
  };
  const left = cluesAt(city, pop, ring, pi, dwelling, react);
  const clues = left.map((c) => {
    put({ room: roomOf(c.owner), what: c.what, owner: c.owner, clue: c.id });
    return noteOf(city, pop, c);
  });
  // one sign for each person whose clues are gone
  for (const owner of new Set(cluesAt(city, pop, ring, pi, dwelling).filter((c) => !left.some((l) => l.id === c.id)).map((c) => c.owner))) {
    put({ room: roomOf(owner), what: TAKEN_LINES[owner % TAKEN_LINES.length], owner, taken: true });
  }
  return { ...view, things, clues };
}

/** A business searched: one back room, holding what its people have moved there. */
function premises(city: City, pop: Population, ring: Ring, businessId: string, known: string[], react: Reaction): Found {
  const b = city.businesses.findIndex((x) => x.id === businessId);
  if (b < 0) return { refused: 'There is no such business.' };
  if (!known.some((id) => { const i = personIndex(city, pop, id); return i >= 0 && pop.work[i] === b; })) {
    return { refused: 'You have no cause to search here: nobody you know of works at this business.' };
  }
  const found = cluesAtWork(city, pop, ring, b, react);
  const rect = { x: 0, y: 0, w: 4, h: 3 };
  return {
    outline: rect, floors: [0], rooms: [{ id: 'r0', kind: 'box_room', floor: 0, rect, sleeps: [] }], doors: [],
    kind: 'flat', frontage: 'street', furniture: [], mentionLabels: {},
    label: city.businesses[b].name, plotId: city.businesses[b].plotId, dwelling: 0,
    people: [...new Set(found.map((c) => c.owner))].map((i) => ({ index: i, id: personId(city, pop, i), name: personName(pop, i), age: pop.age[i] })),
    things: found.map((c) => ({ room: 'r0', what: c.what, owner: c.owner, clue: c.id })),
    clues: found.map((c) => noteOf(city, pop, c)),
  };
}

/** A plate checked by someone near enough to read it. */
function plate(city: City, pop: Population, ring: Ring, carId: string, plotId: string, t: number, held: string[], known: string[], acts: Act[], react: Reaction): Moodless<PlateAnswer> {
  const car = carById(city, carId);
  if (!car || plotIndex(city, pop, plotId) < 0) return { refused: 'There is no such car.' };
  const space = standsAt(city, pop, ring, car, t, react);
  if (!space) return { refused: 'That car has gone.' };
  const { near, by } = byCar(city, pop, space, plotId);
  if (!near) return { refused: 'You are too far away to check that plate. Travel to that street first.', ...(by ? { go: by } : {}) };
  const i = keeperOf(city, pop, ring, car);
  const pinned = i === null ? [] : identified(city, pop, ring, held, (n) => (n.kind === 'car' && n.spot.car.id === carId ? [i] : []));
  // whoever of those the player knows lives nearest: said of any car, whoever it is that it calls on
  let calling: number | null = null;
  if (i !== null && space.id !== car.id && inEvening(t)) {
    const off = (k: number): number => dist(front(city.plots[pop.plot[k]]), space.at);
    for (const id of known) {
      const k = personIndex(city, pop, id);
      if (k >= 0 && k !== i && off(k) <= CALLING && (calling === null || off(k) < off(calling) || (off(k) === off(calling) && k < calling))) calling = k;
    }
  }
  return {
    calling: calling === null ? null : named(city, pop, calling),
    words: car.words, plate: car.plate, identified: pinned,
    keeper: i === null ? null : { ...named(city, pop, i), label: dwellingLabel(city.plots[pop.plot[i]], pop.dwelling[i]) },
    learned: pinned.length > 0 || carSpokenOf(city, pop, ring, carId, acts),
  };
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
  let visit: DebugRing['visit'] = null;
  for (const i of ring.members) {
    const v = visitOf(city, pop, ring, i), t = v ? v.dow * 1440 + 19 * 60 : 0, plotId = v && byCar(city, pop, v.space, city.plots[pop.plot[v.host]].id).by;
    if (visit || !v || !plotId || standsAt(city, pop, ring, v.car, t)?.id !== v.space.id) continue;
    visit = { by: named(city, pop, i), host: named(city, pop, v.host), carId: v.car.id, at: v.space.at, plotId, t };
  }
  return { chain, visit };
}

/**
 * Answer any action but `newCase`, which the worker handles by building the ring. `force` is for tests: it stands in
 * for what the history would make of the ring.
 */
export function play(city: City, pop: Population, ring: Ring, a: Exclude<GameAction, { kind: 'newCase' }>, force?: Reaction): unknown {
  if (a.kind === 'debugRing') return debugRing(city, pop, ring);
  if (a.kind === 'accuse') return accuse(city, pop, ring, a.personId, a.chain, a.confirmedClues);
  // from the history up to last night alone, so it says nothing of the action being answered
  const react = force ?? reactionAt(city, pop, ring, a.acts, a.t);
  const mood = MOOD_LINES[react.step];
  switch (a.kind) {
    case 'who': return { ...who(city, pop, ring, a.plotId, a.t, a.held, react), mood };
    case 'talk': return { ...say(city, pop, ring, a.personId, a.held, react.step, a.acts, force && (() => force.step)), mood };
    case 'search': return { ...search(city, pop, ring, a.plotId, a.dwelling, a.identified, react), mood };
    case 'premises': return { ...premises(city, pop, ring, a.businessId, a.identified, react), mood };
    case 'staff': return { ...staff(city, pop, ring, a.businessId, a.held), mood };
    case 'plate': return { ...plate(city, pop, ring, a.carId, a.plotId, a.t, a.held, a.identified, a.acts, react), mood };
    case 'cars': return parkedIn(city, pop, ring, a.spaces, a.t, react).map((c) => c && { id: c.id, shape: c.shape, colour: c.colour });
    default: throw new Error(`unknown game action ${String((a as { kind: unknown }).kind)}`);
  }
}
