import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { SpatialGrid } from '../core/spatial';
import { isReal } from '../gen/names';
import type { City, WorkKind } from '../model/types';
import { relativesOf } from '../people/family';
import { personName } from '../people/register';
import type { Population } from '../people/types';
import type { Level, Ring, Tie, TieKind } from './types';

// The hidden ring of one case, built on demand from the register and never stored. The person in charge is chosen
// first, then the ring grows downwards: each new member is a relative, workmate or neighbour of the one above, except
// for a few secret ties with no public link, and the case file's person is picked so that the case is not a short one.
// The model has no owner of a business, so the oldest member of staff, who
// holds the single top post (see jobTitle), stands for its owner or manager.

/** Neighbours: the same plot, or front edges (footprint corners 0 -> 1) no further apart than this (metres). */
const NEAR = 60;
const MIN_AGE = 18, MAX_AGE = 75;
const GO_BETWEENS = [2, 3] as const;
const RUNNERS = [4, 5] as const;
const CONTACTS = [8, 10] as const;
const SECRET_TIES = [2, 3] as const;
const MAX_PER_PLOT = 3;
const MIN_STAFF = 3;
const MAX_TRIES = 50;
/**
 * The shortest a case may be, by chainActions' count. That count is one more than a case can take: one talk proves
 * every held tie the member is an end of, so two talks prove the three ties. So no case takes fewer than 12 actions.
 */
const MIN_ACTIONS = 13;
/** Workplaces whose oldest member of staff may be in charge: trading businesses, not schools or public services. */
const BOSS_KINDS: ReadonlySet<WorkKind> = new Set(['shop', 'office', 'industrial', 'warehouse', 'shopping']);
/** How often each real link is followed, when more than one kind is open. */
const LINK_WEIGHT = { relative: 3, workmate: 3, neighbour: 2 } as const;

// ---- lazy indexes
interface PlotIndex { x: Float64Array; y: Float64Array; grid: SpatialGrid<number>; ids: Map<string, number> }
const plotIndexes = new WeakMap<City, PlotIndex>();
function plotsOf(city: City): PlotIndex {
  let c = plotIndexes.get(city);
  if (!c) {
    const n = city.plots.length;
    c = { x: new Float64Array(n), y: new Float64Array(n), grid: new SpatialGrid<number>(city.size, NEAR), ids: new Map(city.plots.map((p, i) => [p.id, i])) };
    for (let p = 0; p < n; p++) {
      const [a, b] = city.plots[p].footprint;
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      c.x[p] = x; c.y[p] = y;
      c.grid.insert(p, { minX: x, minY: y, maxX: x, maxY: y });
    }
    plotIndexes.set(city, c);
  }
  return c;
}

interface Staff { start: Uint32Array; items: Uint32Array; byName: Map<string, number[]> /* businesses of each name */; bosses: number[] /* people who could be in charge */ }
const staffIndexes = new WeakMap<Population, Staff>();
function staffIndexOf(city: City, pop: Population): Staff {
  let c = staffIndexes.get(pop);
  if (!c) {
    const nb = city.businesses.length;
    const start = new Uint32Array(nb + 1);
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) start[pop.work[i] + 1]++;
    for (let b = 0; b < nb; b++) start[b + 1] += start[b];
    const at = start.slice(0, nb), items = new Uint32Array(start[nb]);
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) items[at[pop.work[i]]++] = i;
    const bosses: number[] = [];
    for (let b = 0; b < nb; b++) {
      if (!BOSS_KINDS.has(city.businesses[b].kind) || start[b + 1] - start[b] < MIN_STAFF) continue;
      // the oldest, ties in register order: the same person jobTitle gives the top post
      let top = items[start[b]];
      for (let k = start[b] + 1; k < start[b + 1]; k++) if (pop.age[items[k]] > pop.age[top]) top = items[k];
      if (eligible(pop, top)) bosses.push(top);
    }
    const byName = new Map<string, number[]>();
    city.businesses.forEach((b, k) => { const l = byName.get(b.name); if (l) l.push(k); else byName.set(b.name, [k]); });
    c = { start, items, byName, bosses };
    staffIndexes.set(pop, c);
  }
  return c;
}

/** Does anyone else in i's home share their first name? A clue giving a first name and address must mean one person. */
function namesake(pop: Population, i: number): boolean {
  const k = pop.homeKey[pop.plot[i]] + pop.dwelling[i];
  for (let j = pop.homeStart[k]; j < pop.homeStart[k + 1]; j++) if (j !== i && pop.given[j] === pop.given[i]) return true;
  return false;
}

/** An adult of the right age, whose name is no real one, and the only one of that first name at home. */
function eligible(pop: Population, i: number): boolean {
  return pop.age[i] >= MIN_AGE && pop.age[i] <= MAX_AGE && !isReal(personName(pop, i)) && !namesake(pop, i);
}

/** The people who work at business b, in register order. */
function staffAt(city: City, pop: Population, b: number): Uint32Array {
  const { start, items } = staffIndexOf(city, pop);
  return items.subarray(start[b], start[b + 1]);
}

function nearPlots(city: City, a: number, b: number): boolean {
  if (a === b) return true;
  const { x, y } = plotsOf(city);
  const dx = x[a] - x[b], dy = y[a] - y[b];
  return dx * dx + dy * dy <= NEAR * NEAR;
}

/**
 * The firm whose staff list picks person i out by first name alone, or -1: they need a job there, and nobody else of
 * that first name on the staff of any business of that name, since names repeat and a clue shows only the name.
 */
export function firmOf(city: City, pop: Population, i: number): number {
  const w = pop.work[i];
  if (w < 0 || isReal(city.businesses[w].name)) return -1;
  const twin = (j: number): boolean => j !== i && pop.given[j] === pop.given[i];
  return staffIndexOf(city, pop).byName.get(city.businesses[w].name)!.some((b) => staffAt(city, pop, b).some(twin)) ? -1 : w;
}

/**
 * The fewest actions that prove the chain up from `chain[0]`, where the detective starts: at each link, search the
 * lower member's home and confront them, find the upper member on a staff list (the journey there and the list) or at
 * their address (the journey), then, below the top, travel to their home. 0 if two of them share a plot, as
 * one search might then skip a step.
 */
function chainActions(city: City, pop: Population, chain: number[]): number {
  if (new Set(chain.map((i) => pop.plot[i])).size < chain.length) return 0;
  let actions = 0, place = pop.plot[chain[0]];
  const go = (p: number): void => { if (p !== place) { place = p; actions++; } };
  for (let k = 0; k + 1 < chain.length; k++) {
    const up = chain[k + 1], w = firmOf(city, pop, up);
    go(pop.plot[chain[k]]);
    actions += 2;
    if (w >= 0) { go(plotsOf(city).ids.get(city.businesses[w].plotId)!); actions++; } else go(pop.plot[up]);
  }
  return actions;
}

/** The public link between two people: the first of relative, workmate, neighbour that holds, else secret. */
export function tieKind(city: City, pop: Population, a: number, b: number): TieKind {
  if (relativesOf(pop, a).some((r) => r.i === b)) return 'relative';
  if (pop.work[a] >= 0 && pop.work[a] === pop.work[b]) return 'workmate';
  return nearPlots(city, pop.plot[a], pop.plot[b]) ? 'neighbour' : 'secret';
}

/** The people with a public link to `u`, by kind of link. A person can appear under more than one kind. */
export function linksOf(city: City, pop: Population, u: number): Record<keyof typeof LINK_WEIGHT, number[]> {
  const relative = relativesOf(pop, u).map((r) => r.i);
  const workmate: number[] = [];
  const w = pop.work[u];
  if (w >= 0) {
    const { start, items } = staffIndexOf(city, pop);
    for (let k = start[w]; k < start[w + 1]; k++) workmate.push(items[k]);
  }
  const neighbour: number[] = [];
  const { x, y, grid } = plotsOf(city);
  const pu = pop.plot[u];
  for (const p of grid.query({ minX: x[pu] - NEAR, minY: y[pu] - NEAR, maxX: x[pu] + NEAR, maxY: y[pu] + NEAR })) {
    if (!nearPlots(city, pu, p)) continue;
    // people are stored in plot order, so a plot's residents are one run of the register
    for (let i = pop.homeStart[pop.homeKey[p]]; i < pop.homeStart[pop.homeKey[p + 1]]; i++) neighbour.push(i);
  }
  return { relative, workmate, neighbour };
}

/** One draw of a ring, or null if it breaks a rule and must be drawn again. */
function draw(city: City, pop: Population, r: Rng): Omit<Ring, 'caseSeed' | 'citySeed'> | null {
  const boss = r.pick(staffIndexOf(city, pop).bosses);
  const level = new Map<number, Level>([[boss, 3]]);
  const names = new Set([personName(pop, boss)]);
  const perPlot = new Map<number, number>([[pop.plot[boss], 1]]);
  /** May i join? Not already in, no namesake in the ring, and their plot is not full of members. */
  const free = (i: number): boolean =>
    !level.has(i) && (perPlot.get(pop.plot[i]) ?? 0) < MAX_PER_PLOT && eligible(pop, i) && !names.has(personName(pop, i));

  const nTop = r.int(...GO_BETWEENS), nMid = r.int(...RUNNERS), nLow = r.int(...CONTACTS);
  const secrets = new Set<number>(); // which of the ties, in the order they are made, are secret by design
  const nSecret = r.int(...SECRET_TIES);
  while (secrets.size < nSecret) secrets.add(r.int(0, nTop + nMid + nLow - 1));

  const ties: Tie[] = [];
  const recruit = (upper: number, at: Level): number => {
    let lower = -1;
    if (!secrets.has(ties.length)) {
      const links = linksOf(city, pop, upper);
      const open: [number[], number][] = [];
      for (const kind of ['relative', 'workmate', 'neighbour'] as const) {
        const c = links[kind].filter(free);
        if (c.length) open.push([c, LINK_WEIGHT[kind]]);
      }
      if (open.length) lower = r.pick(r.weighted(open));
    }
    // a secret tie, by design or to fill a gap: anyone with no public link
    for (let t = 0; lower < 0 && t < 1000; t++) {
      const i = r.int(0, pop.count - 1);
      if (free(i) && tieKind(city, pop, i, upper) === 'secret') lower = i;
    }
    if (lower < 0) return -1;
    level.set(lower, at);
    names.add(personName(pop, lower));
    perPlot.set(pop.plot[lower], (perPlot.get(pop.plot[lower]) ?? 0) + 1);
    ties.push({ lower, upper, kind: tieKind(city, pop, lower, upper) });
    return lower;
  };

  /** n new members at this level, under the people above: each of those gets one before any gets a second. */
  const layer = (above: number[], n: number, at: Level): number[] | null => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) {
      const i = recruit(k < above.length ? above[k] : r.pick(above), at);
      if (i < 0) return null;
      out.push(i);
    }
    return out;
  };
  const tops = layer([boss], nTop, 2);
  const mids = tops && layer(tops, nMid, 1);
  const lows = mids && layer(mids, nLow, 0);
  if (!lows) return null;

  if (ties.filter((t) => t.kind === 'secret').length * 2 > ties.length) return null;
  // the case file's person shows no link to the person in charge (not their home, not their workplace), and the way
  // up from them is a long one
  const above = new Map(ties.map((t) => [t.lower, t.upper]));
  const chain = (i: number): number[] => (above.has(i) ? [i, ...chain(above.get(i)!)] : [i]);
  const starts = lows.filter((i) => pop.plot[i] !== pop.plot[boss] && pop.work[i] !== pop.work[boss]
    && chainActions(city, pop, chain(i)) >= MIN_ACTIONS);
  if (!starts.length) return null;

  // the decoy: someone outside the ring with a real link to the person in charge, a workmate for choice
  const links = linksOf(city, pop, boss);
  const plausible = (i: number): boolean =>
    !level.has(i) && pop.plot[i] !== pop.plot[boss] && eligible(pop, i) && !names.has(personName(pop, i));
  const decoys = [links.workmate, links.relative, links.neighbour].map((l) => l.filter(plausible)).find((l) => l.length);
  if (!decoys) return null;
  const start = r.pick(starts), decoy = r.pick(decoys);

  ties.sort((a, b) => a.lower - b.lower || a.upper - b.upper);
  const members = [...level.keys()].sort((a, b) => a - b);
  return { members, level: new Map(members.map((i) => [i, level.get(i)!])), boss, start, decoy, ties };
}

/** The ring of case `caseSeed` in this city: the same inputs always give the same ring. */
export function buildRing(city: City, pop: Population, caseSeed: number): Ring {
  const r = makeRng((deriveSeed(city.seed, 'case') ^ Math.imul(caseSeed + 1, 0x9e3779b1)) >>> 0);
  if (staffIndexOf(city, pop).bosses.length === 0) throw new Error('no business here could have a person in charge');
  for (let t = 0; t < MAX_TRIES; t++) {
    const ring = draw(city, pop, r);
    if (ring) return { caseSeed, citySeed: city.seed, ...ring };
  }
  throw new Error(`no ring found for case ${caseSeed} in ${MAX_TRIES} tries`);
}
