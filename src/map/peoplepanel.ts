import type { SearchResult } from './search';
import type { Occupation } from '../people/types';
import type { PersonCard } from '../people/query';

/** A plot's business list and its flats collapse into a summary over this many entries. */
export const LIST_COLLAPSE_OVER = 12;
/** Most people shown among the search results. */
export const MAX_PEOPLE_RESULTS = 8;

/** The plot a person lives in, from their id (`${plotId}.${dwellingIndex}.${memberIndex}`). */
export function plotIdOfPerson(id: string): string {
  const b = id.lastIndexOf('.');
  const a = b > 0 ? id.lastIndexOf('.', b - 1) : -1;
  return a > 0 ? id.slice(0, a) : id;
}

/** Place results first, then at most `max` people results (an empty people list leaves the places as they are). */
export function mergeResults(places: SearchResult[], people: SearchResult[], max = MAX_PEOPLE_RESULTS): SearchResult[] {
  return places.concat(people.slice(0, max));
}

/** "1 staff", "12 staff": the count on a business's staff link. */
export const staffLabel = (n: number): string => `${n.toLocaleString('en-GB')} staff`;

/** How each occupation reads on a person card. */
export const OCCUPATION_LABELS: Readonly<Record<Occupation, string>> = {
  worker: 'Working', pupil: 'Pupil', student: 'Student', retired: 'Retired', not_working: 'Not working', infant: 'Pre-school',
};
export const occupationLabel = (o: Occupation): string => OCCUPATION_LABELS[o];

/** A workplace on a person card: "<University> — <building>" on a campus, else "<name> (<trade>)". */
export function workplaceLabel(w: NonNullable<PersonCard['work']>): string {
  return w.university ? `${w.university} — ${w.name}` : `${w.name} (${w.trade})`;
}
