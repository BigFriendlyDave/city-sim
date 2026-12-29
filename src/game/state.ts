import type { Vec2 } from '../core/geom';
import type { Act, AnswerOf, CaseFile, ClueNote, GameAction, Named, PlateAnswer, SearchAnswer, StaffAnswer, TalkAnswer, TipCar, Verdict, WhoAnswer } from './protocol';

// The player's side of a case: the clock, the place and the notebook, as pure functions of the state and the worker's
// answers. Nothing here knows the ring; a tie is proven only from what the player has been shown.

/** How a person first got into the notebook. */
export type How = 'case' | 'testimony' | 'clue' | 'records' | 'visit' | 'plate' | 'calling';

export interface HeldClue extends ClueNote {
  /** The id of the person a partial clue has been found to mean, once seen on a staff list or at an address. */
  target: string | null;
  confirmed: boolean;
  /** The business in whose back room it was found; absent for a clue found at its owner's home. */
  at?: string;
}

export interface CaseState {
  v: 7;
  citySeed: number;
  size: number;
  file: CaseFile;
  t: number;
  /** Where the detective is: the plot, and the point the last journey ended at (null until the first). */
  plotId: string;
  at: Vec2 | null;
  /** The identified people, by id: those the player may search, and can accuse. */
  people: Record<string, { name: string; plotId: string; how: How; near?: string /* for 'calling': whose home their car was by */ }>;
  clues: Record<string, HeldClue>;
  /** The cars known to belong to people in the notebook, by the person's id. */
  cars: Record<string, { words: string; plate: string }>;
  /** What people have said, oldest first. */
  log: { t: number; from: Named; text: string; car: TipCar | null }[];
  /** Every talk, search and staff list so far, oldest first: the worker works out from these how the ring takes it. */
  acts: Act[];
  over: 'won' | 'lost' | null;
}

export interface ProvenTie { a: string /* the clue's owner */; b: string; clue: string }

const DAY = 1440;
const NIGHT = 23 * 60, MORNING = 7 * 60, EVENING = 18 * 60;
const TALK = 20, SEARCH = 60, STAFF = 30, PLATE = 20;
/** What a wrong accusation costs. */
const WRONG = 3 * DAY;

export function newState(file: CaseFile, citySeed: number, size: number): CaseState {
  const { id, name, plotId } = file.start;
  return {
    v: 7, citySeed, size, file, t: file.startsAt, plotId, at: null,
    people: { [id]: { name, plotId, how: 'case' } }, clues: {}, cars: {}, log: [], acts: [], over: null,
  };
}

/** Pass time, in whole minutes; the case is lost when it runs out. */
export function advance(s: CaseState, minutes: number): CaseState {
  const t = s.t + Math.ceil(minutes); // journeys are fractional, and a save holds whole minutes
  return { ...s, t, over: s.over ?? (t >= s.file.endsAt ? 'lost' : null) };
}

export function canAct(s: CaseState): { ok: true } | { ok: false; reason: string } {
  if (s.over === 'won') return { ok: false, reason: 'The case is solved.' };
  if (s.over === 'lost' || s.t >= s.file.endsAt) return { ok: false, reason: 'The case is lost: you are out of time.' };
  const m = s.t % DAY;
  return m >= NIGHT || m < MORNING ? { ok: false, reason: 'Wait until morning' } : { ok: true };
}

/** On to the next 07:00. */
export function waitUntilMorning(s: CaseState): CaseState {
  if (s.over) return s;
  const next = Math.floor((s.t - MORNING) / DAY) * DAY + DAY + MORNING;
  return advance(s, next - s.t);
}

/** On to 18:00 today; nothing from then on. */
export function waitUntilEvening(s: CaseState): CaseState {
  const m = s.t % DAY;
  return s.over || m >= EVENING ? s : advance(s, EVENING - m);
}

/** Move to a plot, `minutes` of journey away. */
export function travel(s: CaseState, plotId: string, at: Vec2, minutes: number): CaseState {
  return canAct(s).ok ? advance({ ...s, plotId, at: { x: at.x, y: at.y } }, minutes) : s;
}

function learn(s: CaseState, p: Named, how: How, near?: string): CaseState {
  return s.people[p.id] ? s : { ...s, people: { ...s.people, [p.id]: { name: p.name, plotId: p.plotId, how, ...(near === undefined ? {} : { near }) } } };
}

function pin(s: CaseState, found: WhoAnswer['identified'], how: How): CaseState {
  for (const { clueId, person } of found) {
    const c = s.clues[clueId];
    if (!c) continue;
    s = learn({ ...s, clues: { ...s.clues, [clueId]: { ...c, target: person.id } } }, person, how);
  }
  return s;
}

/** Note a clue found in a home, or in the back room of the business `at`, and the people it names in full. */
export function hold(s: CaseState, c: ClueNote, at?: string): CaseState {
  if (!s.clues[c.id]) s = { ...s, clues: { ...s.clues, [c.id]: { ...c, target: null, confirmed: false, ...(at === undefined ? {} : { at }) } } };
  s = learn(s, c.owner, 'clue');
  return c.about ? learn(s, c.about, 'clue') : s;
}

/** Note something done, at the time it began. */
function did(s: CaseState, kind: Act['kind'], target: string): CaseState {
  return { ...s, acts: [...s.acts, { t: s.t, kind, target }] };
}

/**
 * Does what the player knows point to this car: a held clue, or a witness? The worker's `learned` goes by who was
 * talked to, and one of them may have owned up instead of speaking of the car; the log has what was really said.
 */
export function wasMeant(s: CaseState, a: Exclude<PlateAnswer, { refused: string }>): boolean {
  return a.identified.length > 0 || (a.learned && s.log.some((l) => l.text.includes(a.words) && l.text.includes(`nds ${a.plate.slice(-2)}`)));
}

/** Take in the worker's answer to an action: what was learned, and the time it took. A refused action changes nothing. */
export function record<A extends Exclude<GameAction, { kind: 'newCase' }>>(s: CaseState, action: A, answer: AnswerOf<A>): CaseState {
  if (!canAct(s).ok) return s;
  const kind: GameAction['kind'] = action.kind;
  switch (kind) {
    case 'who': return pin(s, (answer as WhoAnswer).identified, 'visit');
    case 'staff': {
      const out = did(s, 'staff', (action as Extract<GameAction, { kind: 'staff' }>).businessId);
      return advance(pin(out, (answer as StaffAnswer).identified, 'records'), STAFF);
    }
    case 'talk': {
      const a = answer as TalkAnswer;
      let out: CaseState = { ...did(s, 'talk', (action as Extract<GameAction, { kind: 'talk' }>).personId), log: [...s.log, { t: s.t, from: a.from, text: a.text, car: a.car }] };
      if (a.names) out = learn(out, a.names, 'testimony');
      for (const id of a.confirms) if (out.clues[id]) out = { ...out, clues: { ...out.clues, [id]: { ...out.clues[id], confirmed: true } } };
      return advance(out, TALK);
    }
    case 'search':
    case 'premises': {
      const a = answer as SearchAnswer;
      if ('refused' in a) return s;
      const q = action as Extract<GameAction, { kind: 'search' | 'premises' }>;
      const target = q.kind === 'premises' ? q.businessId : `${q.plotId}|${q.dwelling}`;
      const at = q.kind === 'premises' ? a.label : undefined;
      return advance(a.clues.reduce((out, c) => hold(out, c, at), did(s, q.kind, target)), SEARCH);
    }
    case 'plate': {
      const a = answer as PlateAnswer;
      if ('refused' in a) return s;
      const out = pin(did(s, 'plate', (action as Extract<GameAction, { kind: 'plate' }>).carId), a.identified, 'plate');
      const known = !a.keeper ? out : a.calling ? learn(out, a.keeper, 'calling', a.calling.name) : wasMeant(s, a) ? learn(out, a.keeper, 'plate') : out;
      const cars = a.keeper && known.people[a.keeper.id] ? { ...known.cars, [a.keeper.id]: { words: a.words, plate: a.plate } } : known.cars;
      return advance({ ...known, cars }, PLATE);
    }
    case 'accuse': return (answer as Verdict).won ? { ...s, over: 'won' } : advance(s, WRONG);
    default: return s;
  }
}

/** The ties the player has proven: a confirmed clue whose two ends they can both name. */
export function provenTies(s: CaseState): ProvenTie[] {
  const out: ProvenTie[] = [];
  for (const c of Object.values(s.clues)) {
    const a = c.owner.id, b = c.about?.id ?? c.target;
    if (!c.confirmed || !b || !s.people[a] || !s.people[b]) continue;
    if (!out.some((t) => (t.a === a && t.b === b) || (t.a === b && t.b === a))) out.push({ a, b, clue: c.id });
  }
  return out;
}

/** The shortest chain of proven ties from the case file's person to `personId`, or null. */
export function chainTo(s: CaseState, personId: string): string[] | null {
  const ties = provenTies(s);
  const from = new Map<string, string | null>([[s.file.start.id, null]]);
  for (const p of from.keys()) {
    for (const t of ties) {
      const q = t.a === p ? t.b : t.b === p ? t.a : null;
      if (q !== null && !from.has(q)) from.set(q, p);
    }
  }
  if (!from.has(personId)) return null;
  const out: string[] = [];
  for (let p: string | null = personId; p !== null; p = from.get(p)!) out.unshift(p);
  return out;
}

/** The cars people have spoken of, each once, whose keepers the player has yet to learn. */
export function carsToFind(s: CaseState): { car: TipCar; from: Named }[] {
  const known = Object.values(s.cars), out: { car: TipCar; from: Named }[] = [];
  for (const { car, from } of s.log) {
    if (!car || known.some((k) => k.words === car.words && k.plate.endsWith(car.ends))) continue;
    if (!out.some((o) => o.car.words === car.words && o.car.ends === car.ends && o.car.when === car.when)) out.push({ car, from });
  }
  return out;
}

export function save(s: CaseState): string {
  return JSON.stringify(s);
}

type Check = (x: unknown) => boolean;
const str: Check = (x) => typeof x === 'string';
const int: Check = (x) => Number.isInteger(x) && (x as number) >= 0;
const num: Check = (x) => Number.isFinite(x);
const bool: Check = (x) => typeof x === 'boolean';
const oneOf = (...v: unknown[]): Check => (x) => v.includes(x);
const orNull = (c: Check): Check => (x) => x === null || c(x);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const shape = (fields: Record<string, Check>): Check => (x) => isObject(x) && Object.entries(fields).every(([k, c]) => c(x[k]));
const listOf = (c: Check): Check => (x) => Array.isArray(x) && x.every(c);
const dictOf = (c: Check): Check => (x) => isObject(x) && Object.values(x).every(c);

const person = { id: str, name: str, plotId: str };
const isState = shape({
  v: oneOf(7), citySeed: num, size: num, t: int, plotId: str, at: orNull(shape({ x: num, y: num })),
  file: shape({ caseSeed: num, startsAt: int, endsAt: int, start: shape({ ...person, label: str }) }),
  people: dictOf(shape({ name: str, plotId: str, how: oneOf('case', 'testimony', 'clue', 'records', 'visit', 'plate', 'calling'), near: (x) => x === undefined || str(x) })),
  clues: dictOf(shape({
    id: str, what: str, owner: shape(person), about: orNull(shape(person)), firm: orNull(str),
    address: orNull(shape({ plotId: str, dwelling: int, label: str })), car: orNull(shape({ words: str, ends: str, street: str, near: str, plotId: str, when: oneOf('evenings', 'weekdays', 'most days'), other: orNull(shape({ street: str, near: str, plotId: str })) })), target: orNull(str), confirmed: bool,
    at: (x) => x === undefined || str(x),
  })),
  cars: dictOf(shape({ words: str, plate: str })),
  log: listOf(shape({ t: int, from: shape(person), text: str,
    car: orNull(shape({ words: str, ends: str, street: str, near: str, plotId: str, when: str })) })),
  acts: listOf(shape({ t: int, kind: oneOf('talk', 'search', 'staff', 'premises', 'plate'), target: str })),
  over: oneOf(null, 'won', 'lost'),
});

/** A saved case of this city, or null if the text is for another city or is not a sound save. */
export function load(json: string, citySeed: number, size: number): CaseState | null {
  let x: unknown;
  try { x = JSON.parse(json); } catch { return null; }
  if (!isState(x)) return null;
  const s = x as CaseState;
  return s.citySeed === citySeed && s.size === size && Object.entries(s.clues).every(([k, c]) => c.id === k) ? s : null;
}
