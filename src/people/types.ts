export type Role = 'head' | 'partner' | 'child' | 'parent' | 'sharer' | 'student' | 'lodger';
export type Occupation = 'worker' | 'pupil' | 'student' | 'retired' | 'not_working' | 'infant';

export const ROLES: readonly Role[] = ['head', 'partner', 'child', 'parent', 'sharer', 'student', 'lodger'];
export const OCCUPATIONS: readonly Occupation[] = ['worker', 'pupil', 'student', 'retired', 'not_working', 'infant'];

export const ROLE_HEAD = 0, ROLE_PARTNER = 1, ROLE_CHILD = 2, ROLE_PARENT = 3, ROLE_SHARER = 4, ROLE_STUDENT = 5, ROLE_LODGER = 6;
export const OCC_WORKER = 0, OCC_PUPIL = 1, OCC_STUDENT = 2, OCC_RETIRED = 3, OCC_NOT_WORKING = 4, OCC_INFANT = 5;

/** Column store: index i is one person. People are stored in plot order, then dwelling, then member. */
export interface Population {
  count: number;
  plot: Uint32Array;        // index into city.plots
  dwelling: Uint16Array;    // dwelling index within the plot
  member: Uint8Array;       // place in the household
  sex: Uint8Array;          // 0 female, 1 male
  age: Uint8Array;
  role: Uint8Array;         // index into ROLES
  given: Uint16Array;       // index into GIVEN_NAMES
  surname: Uint16Array;     // index into SURNAMES_P
  occupation: Uint8Array;   // index into OCCUPATIONS
  work: Int32Array;         // index into city.businesses, -1 if none (Task 4)
  study: Int32Array;        // index into city.businesses: the school, or the main building of the university; -1 if none
  /** Per (plot, dwelling): first person index; length is the number of dwellings + 1. Dwelling k of plot p is slot homeKey[p] + k. */
  homeStart: Uint32Array;
  /** Per plot: first slot in homeStart; length is the number of plots + 1. */
  homeKey: Uint32Array;
  relStart: Uint32Array; relTo: Uint32Array; relKind: Uint8Array; // family links, CSR (Task 4)
}

/** A family link a -> b: b is a's parent, a's child, or a's sibling. Stored in relKind by index into REL_KINDS. */
export type RelKind = 'parent' | 'child' | 'sibling';
export const REL_KINDS: readonly RelKind[] = ['parent', 'child', 'sibling'];
export const REL_PARENT = 0, REL_CHILD = 1, REL_SIBLING = 2;
