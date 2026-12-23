import { formatAddress } from '../gen/addressing';
import { subUnits } from '../gen/units';
import type { City, Plot } from '../model/types';
import { GIVEN_NAMES, SURNAMES_P } from './peoplenames';
import { personId, personName } from './register';
import { relativesOf } from './family';
import { OCCUPATIONS, ROLES } from './types';
import type { Occupation, Population, RelKind, Role } from './types';
import { DISTRIBUTION_TRADES, INDUSTRIAL_TRADES, OFFICE_TRADES, RETAIL_TRADES } from '../gen/businessdata';

// Pure queries over the register, for the page: who lives in a plot, one person's card, a business's staff, a
// person's neighbours and a name search. The indexes they need are built lazily, once per register.

export interface PersonCard {
  id: string; name: string; age: number; sex: 'F' | 'M'; role: Role; occupation: Occupation;
  home: { plotId: string; label: string; dwelling: number };
  /** `university` is set for a campus building: the university's name (the building alone, e.g. "Main Building", says little). */
  work?: { businessId: string; name: string; trade: string; plotId: string; jobTitle: string; university?: string };
  study?: { name: string; plotId?: string };
  household: { id: string; name: string; role: Role; age: number }[];
  relatives: { id: string; name: string; kind: RelKind; plotId: string; label: string }[];
  workmates: number;
}

// ---- job titles: junior to senior; the last is the top post, picked by age rank within the business
const T = (...t: string[]): string[] => t;
const RETAIL_DEFAULT = T('sales assistant', 'shop assistant', 'supervisor', 'shop manager');
const OFFICE_DEFAULT = T('administrator', 'clerk', 'officer', 'office manager');
const WORKS_DEFAULT = T('machine operator', 'labourer', 'fitter', 'foreman', 'works manager');
const DIST_DEFAULT = T('warehouse operative', 'driver', 'forklift driver', 'supervisor', 'depot manager');

const SPECIFIC: Record<string, string[]> = {
  newsagent: T('paper-round organiser', 'counter assistant', 'shop manager'),
  grocer: T('shelf stacker', 'till operator', 'assistant manager', 'store manager'),
  butcher: T('apprentice butcher', 'butcher', 'master butcher'),
  baker: T('baker\'s assistant', 'baker', 'head baker'),
  chemist: T('dispensing assistant', 'pharmacy technician', 'pharmacist', 'pharmacy manager'),
  hairdresser: T('junior stylist', 'stylist', 'senior stylist', 'salon manager'),
  takeaway: T('kitchen porter', 'counter assistant', 'cook', 'manager'),
  cafe: T('waiter', 'barista', 'cook', 'cafe manager'),
  pub: T('barmaid', 'barman', 'cook', 'pub manager'),
  jeweller: T('sales assistant', 'watch repairer', 'goldsmith', 'shop manager'),
  'department store': T('sales assistant', 'stock controller', 'floor supervisor', 'store manager'),
  opticians: T('optical assistant', 'dispensing optician', 'optometrist', 'practice manager'),
  solicitors: T('legal secretary', 'trainee solicitor', 'solicitor', 'office manager', 'senior partner'),
  accountants: T('bookkeeper', 'trainee accountant', 'accountant', 'office manager', 'senior partner'),
  architects: T('architectural assistant', 'draughtsman', 'architect', 'office manager', 'senior partner'),
  'insurance brokers': T('claims clerk', 'broker', 'underwriter', 'branch manager'),
  'estate agents': T('negotiator', 'valuer', 'lettings officer', 'branch manager'),
  surveyors: T('trainee surveyor', 'surveyor', 'senior surveyor', 'office manager'),
  'consulting engineers': T('technician', 'engineer', 'senior engineer', 'principal engineer'),
  'advertising agency': T('copywriter', 'designer', 'account executive', 'creative director'),
  'recruitment agency': T('resourcer', 'recruitment consultant', 'senior consultant', 'branch manager'),
  'software house': T('junior developer', 'developer', 'senior developer', 'engineering manager'),
  bank: T('cashier', 'bank clerk', 'loans officer', 'branch manager'),
  'management consultants': T('analyst', 'consultant', 'senior consultant', 'partner'),
  'call centre': T('call handler', 'adviser', 'team leader', 'centre manager'),
  'travel agents': T('travel clerk', 'travel consultant', 'branch manager'),
  'vehicle repairs': T('apprentice mechanic', 'mechanic', 'MOT tester', 'garage manager'),
  brewery: T('bottler', 'brewer', 'cellarman', 'head brewer'),
  'printworks': T('print finisher', 'machine minder', 'compositor', 'print manager'),
  haulage: T('driver', 'HGV driver', 'transport planner', 'transport manager'),
  'railway station': T('ticket clerk', 'platform assistant', 'guard', 'station manager'),
  'subway station': T('ticket clerk', 'platform assistant', 'station manager'),
  'primary school': T('classroom assistant', 'teacher', 'principal teacher', 'head teacher'),
  'secondary school': T('classroom assistant', 'teacher', 'principal teacher', 'depute head', 'head teacher'),
  church: T('church officer', 'organist', 'minister'),
  university: T('administrator', 'lecturer', 'senior lecturer', 'professor'),
  'university department': T('department administrator', 'research assistant', 'lecturer', 'professor'),
  library: T('library assistant', 'librarian', 'senior librarian', 'head librarian'),
  "students' union": T('bar staff', 'events assistant', 'activities officer', 'union manager'),
  'sports centre': T('lifeguard', 'fitness instructor', 'coach', 'centre manager'),
  'halls of residence': T('cleaner', 'porter', 'warden', 'hall manager'),
  hospital: T('porter', 'healthcare assistant', 'staff nurse', 'doctor', 'ward sister', 'consultant'),
  'council office': T('clerk', 'administrator', 'planning officer', 'section head'),
  'police station': T('constable', 'desk officer', 'sergeant', 'inspector'),
  'fire station': T('firefighter', 'driver', 'crew commander', 'station commander'),
  'bus depot': T('cleaner', 'bus driver', 'mechanic', 'depot manager'),
  'rail depot': T('cleaner', 'train driver', 'engineer', 'depot manager'),
};

/** The titles of every trade: a trade's own list, else the default of its group. */
export const TITLES: Record<string, string[]> = {};
const fill = (trades: readonly string[], def: string[]): void => { for (const t of trades) TITLES[t] = SPECIFIC[t] ?? def; };
fill(RETAIL_TRADES, RETAIL_DEFAULT);
fill(OFFICE_TRADES, OFFICE_DEFAULT);
fill(INDUSTRIAL_TRADES, WORKS_DEFAULT);
fill(DISTRIBUTION_TRADES, DIST_DEFAULT);
for (const t of Object.keys(SPECIFIC)) if (!TITLES[t]) TITLES[t] = SPECIFIC[t];

/** Top titles that several staff may hold; every other trade's top title is a single post. */
const SHARED_TOP = new Set(['consultant', 'professor', 'partner']);

/** 32-bit FNV-1a hash of a string, mixed. */
function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let k = 0; k < id.length; k++) h = Math.imul(h ^ id.charCodeAt(k), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * The title of a member of staff at a business of this trade. `rank` is their place by age among the business's
 * `staff` people (0 = the oldest). The single top post goes to the oldest alone; everyone else gets a title from
 * the rest of the list, more senior the older they are within the business, varied by a hash of their person id.
 */
export function jobTitle(trade: string, personId: string, rank: number, staff: number): string {
  const list = TITLES[trade] ?? RETAIL_DEFAULT;
  if (rank === 0) return list[list.length - 1];
  const pool = SHARED_TOP.has(list[list.length - 1]) ? list.length : list.length - 1;
  const u = hashId(personId) / 4294967296;
  const s = staff > 1 ? 1 - rank / (staff - 1) : 0;
  const x = 0.55 * s + 0.45 * u;
  return list[Math.min(pool - 1, Math.floor(x * pool))];
}

/** Age rank of person i among the given staff: how many are older, or as old and earlier in the register. */
function ageRank(pop: Population, staff: ArrayLike<number>, from: number, to: number, i: number): number {
  let r = 0;
  for (let k = from; k < to; k++) { const j = staff[k]; if (pop.age[j] > pop.age[i] || (pop.age[j] === pop.age[i] && j < i)) r++; }
  return r;
}

// ---- lazy indexes
interface Cache {
  plotIx: Map<string, number>;
  bizIx: Map<string, number>;
  staffStart?: Uint32Array; staffItems?: Uint32Array;
  sides?: { at: Int32Array; lists: Map<string, number[]> };
  names?: { gl: string[]; sl: string[]; rank: Int32Array; ranks: number };
}
const caches = new WeakMap<Population, Cache>();
function cacheOf(city: City, pop: Population): Cache {
  let c = caches.get(pop);
  if (!c) {
    c = { plotIx: new Map(), bizIx: new Map() };
    city.plots.forEach((p, i) => c!.plotIx.set(p.id, i));
    city.businesses.forEach((b, i) => c!.bizIx.set(b.id, i));
    caches.set(pop, c);
  }
  return c;
}

function staffIndex(city: City, pop: Population, c: Cache): { start: Uint32Array; items: Uint32Array } {
  if (!c.staffStart) {
    const nb = city.businesses.length;
    const start = new Uint32Array(nb + 1);
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) start[pop.work[i] + 1]++;
    for (let b = 0; b < nb; b++) start[b + 1] += start[b];
    const fillAt = start.slice(0, nb), items = new Uint32Array(start[nb]);
    for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) items[fillAt[pop.work[i]]++] = i;
    c.staffStart = start; c.staffItems = items;
  }
  return { start: c.staffStart, items: c.staffItems! };
}

function sideIndex(city: City, c: Cache): { at: Int32Array; lists: Map<string, number[]> } {
  if (!c.sides) {
    const lists = new Map<string, number[]>();
    city.plots.forEach((p, i) => {
      const k = `${p.streetId}|${p.side}`;
      const l = lists.get(k);
      if (l) l.push(i); else lists.set(k, [i]);
    });
    const at = new Int32Array(city.plots.length);
    for (const l of lists.values()) {
      l.sort((a, b) => city.plots[a].s0 - city.plots[b].s0 || a - b);
      l.forEach((pi, k) => { at[pi] = k; });
    }
    c.sides = { at, lists };
  }
  return c.sides;
}

/** The person's index from their id, or -1. */
function indexOfId(city: City, pop: Population, c: Cache, id: string): number {
  const b = id.lastIndexOf('.');
  if (b <= 0) return -1;
  const a = id.lastIndexOf('.', b - 1);
  if (a <= 0) return -1;
  const pi = c.plotIx.get(id.slice(0, a));
  const d = Number(id.slice(a + 1, b)), m = Number(id.slice(b + 1));
  if (pi === undefined || !Number.isInteger(d) || !Number.isInteger(m) || d < 0 || m < 0) return -1;
  const k = pop.homeKey[pi] + d;
  if (k >= pop.homeKey[pi + 1]) return -1;
  const i = pop.homeStart[k] + m;
  return i < pop.homeStart[k + 1] ? i : -1;
}

/** Flat labels of a plot: `subUnits`, and "Flat n" for the flats over a shop (which `subUnits` leaves unlabelled). */
function unitLabels(p: Plot): (string | undefined)[] {
  const u = subUnits(p);
  if (u.length || p.dwellings < 2) return u;
  return Array.from({ length: p.dwellings }, (_, k) => `Flat ${k + 1}`);
}

/** The address of dwelling `d` of a plot, with the flat. */
export function dwellingLabel(p: Plot, d: number): string {
  return formatAddress(p, unitLabels(p)[d]);
}

/** A plot's index from its id, or -1. */
export function plotIndex(city: City, pop: Population, plotId: string): number {
  return cacheOf(city, pop).plotIx.get(plotId) ?? -1;
}

/** A person's index from their id, or -1. */
export function personIndex(city: City, pop: Population, id: string): number {
  return indexOfId(city, pop, cacheOf(city, pop), id);
}

/** The address of person i's home, with the flat. */
function homeLabel(city: City, pop: Population, i: number): string {
  return dwellingLabel(city.plots[pop.plot[i]], pop.dwelling[i]);
}

const sexOf = (pop: Population, i: number): 'F' | 'M' => (pop.sex[i] ? 'M' : 'F');

/** Everyone who lives in a plot, grouped by dwelling in `subUnits` order (a house is one group). */
export function residentsOfPlot(city: City, pop: Population, plotId: string): { label: string; dwelling: number; people: { id: string; name: string; age: number; role: Role }[] }[] {
  const c = cacheOf(city, pop);
  const pi = c.plotIx.get(plotId);
  if (pi === undefined) return [];
  const plot = city.plots[pi], units = unitLabels(plot);
  const out: { label: string; dwelling: number; people: { id: string; name: string; age: number; role: Role }[] }[] = [];
  const k0 = pop.homeKey[pi];
  for (let k = k0; k < pop.homeKey[pi + 1]; k++) {
    const people = [];
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) people.push({ id: personId(city, pop, i), name: personName(pop, i), age: pop.age[i], role: ROLES[pop.role[i]] });
    out.push({ label: formatAddress(plot, units[k - k0]), dwelling: k - k0, people });
  }
  return out;
}

/** The name of the university whose campus holds this plot, if any. */
function universityAt(city: City, c: Cache, plotId: string): string | undefined {
  const pi = c.plotIx.get(plotId);
  const campus = pi === undefined ? undefined : city.plots[pi].campus;
  return campus ? city.universities.find((u) => u.id === campus.universityId)?.name : undefined;
}

export function personCard(city: City, pop: Population, id: string): PersonCard | null {
  const c = cacheOf(city, pop);
  const i = indexOfId(city, pop, c, id);
  if (i < 0) return null;
  const plot = city.plots[pop.plot[i]];
  const home = pop.homeKey[pop.plot[i]] + pop.dwelling[i];
  const household: PersonCard['household'] = [];
  for (let j = pop.homeStart[home]; j < pop.homeStart[home + 1]; j++) {
    if (j !== i) household.push({ id: personId(city, pop, j), name: personName(pop, j), role: ROLES[pop.role[j]], age: pop.age[j] });
  }
  const relatives: PersonCard['relatives'] = relativesOf(pop, i).map((r) => ({
    id: personId(city, pop, r.i), name: personName(pop, r.i), kind: r.kind, plotId: city.plots[pop.plot[r.i]].id, label: homeLabel(city, pop, r.i),
  }));
  const card: PersonCard = {
    id, name: personName(pop, i), age: pop.age[i], sex: sexOf(pop, i), role: ROLES[pop.role[i]], occupation: OCCUPATIONS[pop.occupation[i]],
    home: { plotId: plot.id, label: homeLabel(city, pop, i), dwelling: pop.dwelling[i] }, household, relatives, workmates: 0,
  };
  const w = pop.work[i];
  if (w >= 0) {
    const b = city.businesses[w];
    const { start: s, items } = staffIndex(city, pop, c);
    const title = jobTitle(b.trade, id, ageRank(pop, items, s[w], s[w + 1], i), s[w + 1] - s[w]);
    card.work = { businessId: b.id, name: b.name, trade: b.trade, plotId: b.plotId, jobTitle: title };
    const uni = universityAt(city, c, b.plotId);
    if (uni) card.work.university = uni;
    card.workmates = s[w + 1] - s[w] - 1;
  }
  const st = pop.study[i];
  if (st >= 0) {
    const b = city.businesses[st];
    // a campus building's students study at the university, not the "Main Building"
    card.study = { name: universityAt(city, c, b.plotId) ?? b.name, plotId: b.plotId };
  }
  return card;
}

/** The people who work at a business: the total, and the first `limit` in register order. */
export function staffList(city: City, pop: Population, businessId: string, limit: number): { total: number; people: { id: string; name: string; jobTitle: string }[] } {
  const c = cacheOf(city, pop);
  const b = c.bizIx.get(businessId);
  if (b === undefined) return { total: 0, people: [] };
  const { start, items } = staffIndex(city, pop, c);
  const trade = city.businesses[b].trade;
  const n = start[b + 1] - start[b];
  // age ranks of the whole staff: oldest first, ties in register order
  const byAge = Array.from(items.subarray(start[b], start[b + 1])).sort((x, y) => pop.age[y] - pop.age[x] || x - y);
  const rank = new Map<number, number>();
  byAge.forEach((i, r) => rank.set(i, r));
  const people = [];
  for (let k = start[b]; k < start[b + 1] && people.length < limit; k++) {
    const i = items[k], pid = personId(city, pop, i);
    people.push({ id: pid, name: personName(pop, i), jobTitle: jobTitle(trade, pid, rank.get(i)!, n) });
  }
  return { total: start[b + 1] - start[b], people };
}

const MAX_NEIGHBOURS = 30, MAX_REACH = 12;

/** Other households in the same plot, then those in the next plots along the same side of the street (nearest first, either way). */
export function neighbours(city: City, pop: Population, id: string): { id: string; name: string; label: string }[] {
  const c = cacheOf(city, pop);
  const me = indexOfId(city, pop, c, id);
  if (me < 0) return [];
  const pi = pop.plot[me], mine = pop.homeKey[pi] + pop.dwelling[me];
  const out: { id: string; name: string; label: string }[] = [];
  const take = (p: number, skipHome: number): void => {
    for (let k = pop.homeKey[p]; k < pop.homeKey[p + 1] && out.length < MAX_NEIGHBOURS; k++) {
      if (k === skipHome) continue;
      for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1] && out.length < MAX_NEIGHBOURS; i++) {
        out.push({ id: personId(city, pop, i), name: personName(pop, i), label: homeLabel(city, pop, i) });
      }
    }
  };
  take(pi, mine);
  const sides = sideIndex(city, c);
  const plot = city.plots[pi];
  const list = sides.lists.get(`${plot.streetId}|${plot.side}`)!;
  const at = sides.at[pi];
  for (let d = 1; d <= MAX_REACH && out.length < MAX_NEIGHBOURS; d++) {
    if (at + d < list.length) take(list[at + d], -1);
    if (at - d >= 0) take(list[at - d], -1);
  }
  return out;
}

// ---- search
function nameIndex(c: Cache): NonNullable<Cache['names']> {
  if (!c.names) {
    const G = GIVEN_NAMES.length, S = SURNAMES_P.length;
    const full = new Array<string>(G * S);
    for (let g = 0; g < G; g++) for (let s = 0; s < S; s++) full[g * S + s] = `${GIVEN_NAMES[g]} ${SURNAMES_P[s]}`;
    const order = Array.from({ length: G * S }, (_, k) => k).sort((a, b) => (full[a] < full[b] ? -1 : full[a] > full[b] ? 1 : a - b));
    const rank = new Int32Array(G * S);
    let r = -1;
    order.forEach((k, j) => { if (j === 0 || full[k] !== full[order[j - 1]]) r++; rank[k] = r; });
    c.names = { gl: GIVEN_NAMES.map((n) => n.toLowerCase()), sl: SURNAMES_P.map((n) => n.toLowerCase()), rank, ranks: r + 1 };
  }
  return c.names;
}

/** People whose given name, surname or full name starts with `q` (any case), sorted by name then id. */
export function searchPeople(city: City, pop: Population, q: string, limit: number): { id: string; label: string; plotId: string }[] {
  const needle = q.trim().toLowerCase();
  if (!needle || limit <= 0) return [];
  const c = cacheOf(city, pop);
  const nx = nameIndex(c);
  const G = nx.gl.length, S = nx.sl.length;
  const spaced = needle.includes(' ');
  const gm = nx.gl.map((n) => n.startsWith(needle)), sm = nx.sl.map((n) => n.startsWith(needle));
  const hit = new Uint8Array(G * S);
  for (let g = 0; g < G; g++) for (let s = 0; s < S; s++) hit[g * S + s] = gm[g] || sm[s] || (spaced && `${nx.gl[g]} ${nx.sl[s]}`.startsWith(needle)) ? 1 : 0;
  // the smallest name rank that brings the matches to `limit`, then only the people at or below it are sorted
  const perRank = new Int32Array(nx.ranks);
  for (let i = 0; i < pop.count; i++) { const k = pop.given[i] * S + pop.surname[i]; if (hit[k]) perRank[nx.rank[k]]++; }
  let cut = -1, acc = 0;
  for (let r = 0; r < nx.ranks; r++) { acc += perRank[r]; if (acc >= limit) { cut = r; break; } }
  if (cut < 0) cut = nx.ranks - 1;
  const found: { i: number; rank: number; id: string }[] = [];
  for (let i = 0; i < pop.count; i++) {
    const k = pop.given[i] * S + pop.surname[i];
    if (hit[k] && nx.rank[k] <= cut) found.push({ i, rank: nx.rank[k], id: personId(city, pop, i) });
  }
  found.sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return found.slice(0, limit).map((f) => ({
    id: f.id, label: `${personName(pop, f.i)}, ${pop.age[f.i]}, ${homeLabel(city, pop, f.i)}`, plotId: city.plots[pop.plot[f.i]].id,
  }));
}
