import { dist } from '../core/geom';
import { deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { relativesOf } from '../people/family';
import type { Population } from '../people/types';
import { front } from './cars';
import { eveningOf } from './routine';
import type { Ring } from './types';
import { worksOf } from './works';

// Who calls on whom, on their one regular evening out of the week: always the same person. In a case it is mostly
// someone's superior who calls; anyone else may call on a relative or a workmate. Where they park is in traffic.ts.

/** Nobody drives to see someone who lives this near (m). */
const WALK = 250;
const ADULT = 18;
/** One in this many people calls on someone: few enough that a strange car in a street is worth a look. */
const CALLS = 6;

/** Could `i` drive over to `host` every week? Not if the host is out that evening too. */
function may(city: City, pop: Population, i: number, host: number): boolean {
  return i !== host && pop.age[host] >= ADULT && eveningOf(city, pop, i) !== eveningOf(city, pop, host)
    && dist(front(city.plots[pop.plot[i]]), front(city.plots[pop.plot[host]])) > WALK;
}

/** Whom this person calls on, whatever the case, or null: one in CALLS of those with a regular evening out try one person they know. */
export function hostOf(city: City, pop: Population, i: number): number | null {
  if (pop.age[i] < ADULT || eveningOf(city, pop, i) === null) return null;
  const n = deriveSeed(city.seed, `calls:${i}`);
  if (n % CALLS) return null;
  const pick = n >>> 8;
  let host: number | undefined;
  if (deriveSeed(city.seed, `callson:${i}`) % 2 && pop.work[i] >= 0) { const l = worksOf(city, pop).staff[pop.work[i]]; host = l[pick % l.length]; }
  else { const l = relativesOf(pop, i); host = l.length ? l[pick % l.length].i : undefined; }
  return host !== undefined && may(city, pop, i, host) ? host : null;
}

const byWork = new WeakMap<Population, Map<number, Map<number, number[]>>>();
/** Everyone whose hostOf is this person, in a fixed order. */
export function callersOf(city: City, pop: Population, host: number): number[] {
  const out = new Set(relativesOf(pop, host).map((r) => r.i).filter((i) => hostOf(city, pop, i) === host));
  const w = pop.work[host];
  if (w >= 0) {
    let m = byWork.get(pop);
    if (!m) byWork.set(pop, (m = new Map()));
    let calls = m.get(w);
    if (!calls) {
      m.set(w, (calls = new Map()));
      for (const i of worksOf(city, pop).staff[w]) {
        const h = hostOf(city, pop, i);
        if (h === null) continue;
        const l = calls.get(h);
        if (l) l.push(i); else calls.set(h, [i]);
      }
    }
    for (const i of calls.get(host) ?? []) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Whom each person of the case calls on: someone who answers to them, the one the case starts with for choice; or now and
 * then, if there is nobody, whoever they answer to.
 */
export function caseHosts(city: City, pop: Population, ring: Ring): Map<number, number> {
  const out = new Map<number, number>();
  for (const i of ring.members) {
    const n = deriveSeed((deriveSeed(city.seed, 'casecalls') ^ Math.imul(ring.caseSeed + 1, 0x9e3779b1)) >>> 0, `${i}`);
    if (eveningOf(city, pop, i) === null) continue;
    const down = ring.ties.filter((t) => t.upper === i).map((t) => t.lower).filter((h) => may(city, pop, i, h));
    const up = ring.ties.filter((t) => t.lower === i).map((t) => t.upper).filter((h) => may(city, pop, i, h));
    const from = down.includes(ring.start) ? [ring.start] : down.length ? down : up;
    if (from.length && (down.length || n % 5 === 0)) out.set(i, from[(n >>> 8) % from.length]);
  }
  const theirs = hostOf(city, pop, ring.decoy);
  if (theirs !== null) out.set(ring.decoy, theirs);
  return out;
}
