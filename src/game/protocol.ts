import type { HomeView, Thing } from '../homes/types';
import type { Whereabouts } from './routine';

export type { Whereabouts };

// What passes between the page and the worker: types only. No answer carries levels, ties or the ring's members.
// A person is named (`Named`) only when the action has earned their full name.

export interface Named { id: string; name: string; plotId: string /* their home */ }

/** A held clue and the person this answer shows it to mean. */
export interface Identified { clueId: string; person: Named }

export interface CaseFile { caseSeed: number; start: Named & { label: string }; startsAt: number; endsAt: number }

/**
 * One thing the player has done, kept in the save and sent with every action: `t` is when it began, `target` a person
 * id (talk), `${plotId}|${dwelling}` (search), a business id (staff, premises) or a car's id (plate).
 */
export type Act = { t: number; kind: 'talk' | 'search' | 'staff' | 'premises' | 'plate'; target: string };

/** `t` is the time the action begins; `acts` is everything done before it, oldest first. */
export type GameAction =
  | { kind: 'newCase'; caseSeed: number }                                                                 // -> CaseFile
  | { kind: 'who'; plotId: string; t: number; held: string[]; acts: Act[] }                               // -> WhoAnswer
  | { kind: 'talk'; personId: string; held: string[]; t: number; acts: Act[] }                            // -> TalkAnswer
  | { kind: 'search'; plotId: string; dwelling: number; identified: string[]; t: number; acts: Act[] }    // -> SearchAnswer
  | { kind: 'staff'; businessId: string; held: string[]; t: number; acts: Act[] }                         // -> StaffAnswer
  | { kind: 'premises'; businessId: string; identified: string[]; t: number; acts: Act[] }                // -> SearchAnswer
  | { kind: 'plate'; carId: string; plotId: string; held: string[]; identified: string[]; t: number; acts: Act[] } // -> PlateAnswer (plotId: where the detective is)
  | { kind: 'cars'; spaces: string[]; t: number; acts: Act[] }                                            // -> CarsAnswer
  | { kind: 'accuse'; personId: string; chain: string[]; confirmedClues: string[]; acts: Act[] }          // -> Verdict
  | { kind: 'debugRing' };                                                                                // -> DebugRing (tests only: ?e2e or DEV)

/** The answer to the ring's secret, for the end-to-end test alone: one chain from the case file's person to the boss. */
export interface DebugRing {
  chain: (Named & { dwelling: number })[];
  /** One member's weekly visit to another: the car, a place by it, and a time it is there. */
  visit: { by: Named; host: Named; carId: string; at: { x: number; y: number }; plotId: string; t: number } | null;
}

/** Who is in. `usuallyIn` is filled only where nobody is, but for word that someone has left town. */
export interface WhoAnswer {
  homes: { dwelling: number; label: string; people: { id: string; name: string }[]; usuallyIn: string[] }[];
  works: { businessId: string; name: string; people: { id: string; name: string }[]; usuallyIn: string[] }[];
  identified: Identified[];
  mood: string;
}

export interface TipCar { words: string; ends: string; street: string; near: string; plotId: string; when: string /* 'evenings', 'Tuesday evenings' */ }

export interface TalkAnswer {
  from: Named;
  text: string;
  /** Who is spoken of: in anyone's gossip, or in the lie of a member who confirms. Hearsay: it proves no tie. */
  names: Named | null;
  /** A car spoken of, and when and where to look for it. */
  car: TipCar | null;
  /** The held clue ids this person owns up to. */
  confirms: string[];
  mood: string;
}

/** One clue found in a home or at a business. */
export interface ClueNote {
  id: string;
  what: string;
  /** The member of the household it belongs to. */
  owner: Named;
  /** The person it names in full, or null if it gives only a first name with `firm` or `address`, or a `car`. */
  about: Named | null;
  firm: string | null;
  address: { plotId: string; dwelling: number; label: string } | null;
  /** What the car looks like, how its plate ends, its street and the cross street by it, a plot there to go to, and when; and `other`: where it is the rest of the time. */
  car: { words: string; ends: string; street: string; near: string; plotId: string; when: 'evenings' | 'weekdays' | 'most days'; other: { street: string; near: string; plotId: string } | null } | null;
}

export type SearchAnswer =
  | { refused: string; mood: string }
  | (Omit<HomeView, 'things'> & { things: (Thing & { clue?: string; taken?: true })[]; clues: ClueNote[]; mood: string });

export interface StaffAnswer { total: number; people: { id: string; name: string; jobTitle: string }[]; identified: Identified[]; mood: string }

/**
 * A car and its keeper. `learned`: the keeper belongs in the notebook, for a held clue or a witness meant this car.
 * `calling`: so do they if this is set, for the car is away from home of an evening, near the home of this person the player knows.
 */
export type PlateAnswer =
  /** `go`: a plot by the car, if the detective is too far from it. */
  | { refused: string; go?: string; mood: string }
  | { words: string; plate: string; keeper: (Named & { label: string }) | null; learned: boolean; calling: Named | null; identified: Identified[]; mood: string };

/** What stands in each of the spaces asked about, in their order: a car by its id, or null. */
export type CarsAnswer = ({ id: string; shape: 'hatch' | 'saloon' | 'estate' | 'van'; colour: string } | null)[];

export interface Verdict { won: boolean; reason: string }

export type AnswerOf<A extends GameAction> =
  A extends { kind: 'newCase' } ? CaseFile
    : A extends { kind: 'who' } ? WhoAnswer
      : A extends { kind: 'talk' } ? TalkAnswer
        : A extends { kind: 'search' | 'premises' } ? SearchAnswer
          : A extends { kind: 'staff' } ? StaffAnswer
            : A extends { kind: 'plate' } ? PlateAnswer
              : A extends { kind: 'cars' } ? CarsAnswer
                : A extends { kind: 'debugRing' } ? DebugRing
                  : Verdict;
