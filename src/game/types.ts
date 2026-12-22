/** 0 street contact, 1 runner, 2 go-between, 3 the person in charge. */
export type Level = 0 | 1 | 2 | 3;

/** The public link behind a tie: the first of relative, workmate, neighbour that holds in the register, else secret. */
export type TieKind = 'relative' | 'workmate' | 'neighbour' | 'secret';

/** Person indices; level(upper) = level(lower) + 1. */
export interface Tie { lower: number; upper: number; kind: TieKind }

export interface Ring {
  caseSeed: number;
  citySeed: number;  // the city's, so that ids differ between cities
  members: number[]; // person indices, sorted
  level: Map<number, Level>;
  boss: number;
  start: number;     // the street contact named in the case file
  decoy: number;     // no member: the one a note in the boss's home points at, so that home looks like the others
  ties: Tie[];       // sorted by lower, then upper
}
