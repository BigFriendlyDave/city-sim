import { dist, polylineLength, pointAtChainage } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import type { District, DistrictType, RailNode, Street, Terrain, WaterBody } from '../model/types';
import { relabelEdges } from './streetnet';
import { heightAt } from './terrain';
import type { RoadGraph } from './roadgraph';
import { DISTRICT_PREFIX, DISTRICT_SUFFIX, DISTRICT_WORDS, QUALIFIERS, REAL_GLASGOW, STATION_WORDS, STEM_POOL } from './namedata';

export const STREET_WORDS = [
  'Road', 'Street', 'Avenue', 'Drive', 'Terrace', 'Place', 'Gate', 'Brae', 'Lane', 'Close', 'Wynd', 'Crescent',
  'Gardens', 'Court', 'Way', 'Square',
] as const;
export type StreetWord = (typeof STREET_WORDS)[number];

/** `now`: what it is called, where its street is drawn by another name. */
export interface Landmark { kind: 'station' | 'canal' | 'river' | 'church' | 'park' | 'university' | 'college'; at: Vec2; name: string; now?: string }

/** Closes are dead ends shorter than this (m). */
export const CLOSE_MAX = 250;
/** Crescents have curvature (chord / length) below this. */
export const CRESCENT_CURVATURE = 0.85;
/** Brae needs a mean gradient of at least this. */
export const BRAE_GRADIENT = 0.06;
const SAMPLE = 10;
/** Invented UK-style motorway numbers (no real UK motorway: M8x, M91-M99, M841-M849), drawn in shuffled blocks. */
const MOTORWAY_BLOCKS = [[81, 89], [91, 99], [841, 849]];
/** Longest street (m) that may take each word; longer streets fall back to Road/Street/Avenue/Drive. */
export const WORD_CAP: Partial<Record<string, number>> = {
  Wynd: 300, Lane: 300, Place: 400, Court: 400, Square: 400, Gardens: 500, Terrace: 900, Brae: 900, Close: CLOSE_MAX,
};
const CAP = WORD_CAP;

const realWords = new Set(REAL_GLASGOW);
/** True if any word of the name is a real Glasgow name (REAL_GLASGOW). */
export const isReal = (name: string): boolean => name.toLowerCase().split(/\s+/).some((w) => realWords.has(w));

const ABBREV: Record<string, string> = {
  st: 'street', rd: 'road', ave: 'avenue', av: 'avenue', dr: 'drive', cres: 'crescent', gdns: 'gardens',
  pl: 'place', ct: 'court', sq: 'square', ter: 'terrace', terr: 'terrace',
};

/** Lower case, punctuation stripped, street-word abbreviations expanded ("45 Hamilton St." -> "45 hamilton street"). */
export function normaliseStreetName(s: string): string {
  const words = s.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w.length > 0);
  return words.map((w) => ABBREV[w] ?? w).join(' ');
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Straightness of a line: end-to-end distance over length (1 = straight; small = strongly curved). */
export function curvature(line: Vec2[]): number {
  const L = polylineLength(line);
  return L === 0 ? 1 : dist(line[0], line[line.length - 1]) / L;
}

/** Mean absolute gradient (rise over run) sampled every ~10 m along a line. */
export function meanGradient(t: Terrain, line: Vec2[]): number {
  const L = polylineLength(line);
  if (L === 0) return 0;
  const n = Math.max(1, Math.ceil(L / SAMPLE));
  let prev = pointAtChainage(line, 0).pt;
  let rise = 0;
  for (let i = 1; i <= n; i++) {
    const p = pointAtChainage(line, (L * i) / n).pt;
    rise += Math.abs(heightAt(t, p.x, p.y) - heightAt(t, prev.x, prev.y));
    prev = p;
  }
  return rise / L;
}

// ---- districts ----

/** A name that is the same word twice, and what such a place is called instead: no other can have that name. Changed only once all are drawn, so that the rest stay as they are. */
export const sound = (name: string): string => name.replace('Millmill', 'Milltown');
/** What `sound` made its name of. */
const unsound = (name: string): string => name.replace('Milltown', 'Millmill');

/** What a street is called without its last word. */
export const streetStem = (s: { name: string; word: string }): string => (s.word && s.name.endsWith(` ${s.word}`) ? s.name.slice(0, -s.word.length - 1) : s.name);

/**
 * The name that a place was first drawn with, before stations were named by where they lie. Plot ids, and the draws for
 * businesses, are made of that: so the names that are put right change nothing else, such as who works where.
 */
export interface Drawn {
  /** By the station's name now. */
  stations: Map<string, string>;
  /** By the street's id. */
  streets: Map<string, { now: { name: string; stem: string }; was: { name: string; stem: string } }>;
}
/** The name that `name`, of something on `streetId`, was drawn with. */
export function drawnAs(d: Drawn | undefined, name: string, streetId: string): string {
  if (!d) return name;
  const station = d.stations.get(name), on = d.streets.get(streetId);
  if (station) return station;
  // halls of residence have their street's name
  if (on && name.startsWith(`${on.now.stem} Halls`)) return on.was.stem + name.slice(on.now.stem.length);
  // subway stations are named after streets, which need not be their own
  for (const { now, was } of d.streets.values()) if (name === `${now.name} subway station`) return `${was.name} subway station`;
  return unsound(name);
}

/** A Scottish-flavoured place name ("Balhill", "Kirkton"). */
export function placeName(rng: Rng): string {
  if (rng.chance(0.25)) return rng.pick(DISTRICT_WORDS);
  const pre = rng.pick(DISTRICT_PREFIX), suf = rng.pick(DISTRICT_SUFFIX);
  return pre + (pre.endsWith(suf[0]) ? suf.slice(1) : suf);
}

/** Give every district a unique Scottish-flavoured name. */
export function nameDistricts(seed: number, districts: District[]): void {
  const rng = makeRng(deriveSeed(seed, 'district-names'));
  const used = new Set<string>();
  for (const d of districts) {
    let name = '';
    for (let i = 0; i < 200 && !name; i++) {
      const c = placeName(rng);
      if (c.length >= 2 && !used.has(c) && !isReal(c)) name = c;
    }
    for (let i = 0; !name; i++) {
      const c = `${QUALIFIERS[i % QUALIFIERS.length]} ${placeName(rng)}`;
      if (!used.has(c) && !isReal(c)) name = c;
    }
    used.add(name);
    d.name = name;
  }
}

/** The city's own name, drawn like a district name: never a real Glasgow name, never a district's name. */
export function nameCity(seed: number, districts: District[]): string {
  const rng = makeRng(deriveSeed(seed, 'city-name'));
  const taken = new Set(districts.map((d) => d.name));
  for (let i = 0; i < 200; i++) {
    const c = placeName(rng);
    if (c.length >= 2 && !taken.has(c) && !isReal(c)) return c;
  }
  for (let i = 0; ; i++) {
    const c = `${QUALIFIERS[i % QUALIFIERS.length]} ${placeName(rng)}`;
    if (!taken.has(c) && !isReal(c)) return c;
  }
}

/** Step size (m) when walking from a station towards the centre to find a district. */
const STATION_STEP = 25;

/**
 * The district a station is named after: the one at the node, else the first one met walking
 * straight towards the city centre (a terminus on the map edge or on water), else the district
 * with the nearest outline vertex. Never a made-up name.
 */
export function stationDistrict(p: Vec2, centre: Vec2, districts: District[], districtAt: (x: number, y: number) => number): number {
  const L = dist(p, centre);
  const n = Math.max(1, Math.ceil(L / STATION_STEP));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const id = districtAt(p.x + (centre.x - p.x) * t, p.y + (centre.y - p.y) * t);
    if (id >= 0) return id;
  }
  let best = -1, bd = Infinity;
  for (const d of districts) {
    for (const v of d.polygon) {
      const dd = dist(v, p);
      if (dd < bd) { bd = dd; best = d.id; }
    }
  }
  return best;
}

/** The middle of an outline's corners. */
const middleOf = (pts: Vec2[]): Vec2 => ({ x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length });

/**
 * Give stations real names, after nameDistricts: "<District> Station", termini "<District> Central". Uses the district at the
 * node, or the nearest one towards the centre (see stationDistrict). Where several are named after one district, the nearest
 * to its middle has the plain name. Another is "North <District>" only where it lies mostly to the north of that and is the
 * northernmost of them all, and so for the other three; the rest get a second word ("<District> Parkway Station"). Of termini
 * the first has the plain name. Returns the names by which streets are drawn (see nameStreets), by node.
 */
export function nameStations(nodes: RailNode[], districts: District[], districtAt: (x: number, y: number) => number, centre: Vec2): Map<number, string> {
  const byId = new Map<number, District>(), groups = new Map<number, RailNode[]>();
  for (const d of districts) byId.set(d.id, d);
  for (const n of nodes) {
    if (!n.station) continue;
    const id = stationDistrict(n, centre, districts, districtAt), l = groups.get(id);
    if (!byId.has(id)) throw new Error('nameStations: no districts');
    if (l) l.push(n); else groups.set(id, [n]);
  }
  // streets were always named after stations told apart in this order, and go on being: else every street would have another name
  const drawn = new Map<number, string>(), given = new Set<string>();
  for (const n of nodes) {
    if (!n.station) continue;
    const base = byId.get(stationDistrict(n, centre, districts, districtAt))!.name, tail = n.station.terminus ? 'Central' : 'Station';
    let name = `${base} ${tail}`;
    for (let i = 0; given.has(name); i++) name = `${QUALIFIERS[i % QUALIFIERS.length]} ${base} ${tail}${i >= QUALIFIERS.length ? ` ${i}` : ''}`;
    given.add(name);
    drawn.set(n.id, name);
  }
  const used = new Set<string>();
  for (const [id, all] of groups) {
    const { name: base, polygon } = byId.get(id)!, mid = polygon.length ? middleOf(polygon) : all[0];
    for (const terminus of [true, false]) {
      const tail = terminus ? 'Central' : 'Station', group = all.filter((n) => n.station!.terminus === terminus).sort((a, b) => (terminus ? 0 : dist(a, mid) - dist(b, mid)) || a.id - b.id), [first] = group;
      let extra = 0;
      for (const n of group) {
        const dx = n.x - first.x, dy = n.y - first.y, others = all.filter((o) => o !== n);
        // y runs to the south; the way it lies most comes first
        const ways = [
          { name: dy < 0 ? 'North' : 'South', by: Math.abs(dy), all: others.every((o) => (o.y - n.y) * Math.sign(dy) < 0) },
          { name: dx > 0 ? 'East' : 'West', by: Math.abs(dx), all: others.every((o) => (o.x - n.x) * Math.sign(dx) < 0) },
        ].filter((w, i, l) => w.all && w.by >= l[1 - i].by / 2).sort((a, b) => b.by - a.by);
        let name = n === first ? `${base} ${tail}` : ways.length ? `${ways[0].name} ${base} ${tail}` : '';
        while (!name || used.has(name)) { name = `${base} ${STATION_WORDS[extra % STATION_WORDS.length]} ${tail}${extra >= STATION_WORDS.length ? ` ${extra}` : ''}`; extra++; }
        used.add(name);
        n.station!.name = name;
      }
    }
  }
  return drawn;
}

// ---- rivers ----

/** Scottish-style river stems. Never a real Glasgow-area river (Clyde, Kelvin, Cart, Leven, Forth, Tay, Tweed). */
export const RIVER_STEMS: readonly string[] = [
  'Annan', 'Esk', 'Nith', 'Teviot', 'Ettrick', 'Spey', 'Deveron', 'Ythan', 'Ugie', 'Findhorn', 'Nairn', 'Lossie',
  'Conon', 'Garry', 'Tummel', 'Isla', 'Almond', 'Earn', 'Ericht', 'Lyon', 'Fillan', 'Orchy', 'Etive', 'Lochy',
  'Moriston', 'Oykel', 'Brora', 'Helmsdale', 'Naver', 'Thurso', 'Lunan', 'Eden', 'Leader', 'Gala', 'Yarrow',
  'Ale', 'Jed', 'Blackadder', 'Biel', 'Girvan', 'Stinchar', 'Doon', 'Ayr', 'Irvine', 'Fruin', 'Endrick', 'Teith',
  'Allan', 'Bervie', 'Cowie', 'Muick', 'Gairn', 'Feugh', 'Bogie', 'Urie', 'Carron',
].filter((s) => !REAL_GLASGOW.includes(s.toLowerCase()));
const RIVER_FORMS: readonly ((stem: string) => string)[] = [(s) => `River ${s}`, (s) => `${s} Water`, (s) => `White ${s}`];
/**
 * Body ids that get names, in drawing order. 'river-b' comes last so Glasgow-like cities keep the names they had;
 * a Pittsburgh-like city may then draw one more stem, for river A above the confluence.
 */
const NAMED_RIVERS = ['river', 'tributary-city', 'tributary-far', 'river-b'];
/** Pittsburgh-like: the chance that the joined river keeps river A's name all the way (else A gets its own above the confluence). */
const JOINED_KEEPS_A_NAME = 0.5;

/** The stem inside a river name ("River Esk", "Esk Water", "White Esk" -> "Esk"). */
export function riverStem(name: string): string {
  return name.replace(/^River /, '').replace(/^White /, '').replace(/ Water$/, '');
}

/**
 * Name the rivers: distinct stems, forms ("River <Stem>", "<Stem> Water", "White <Stem>") cycled in a seeded order.
 * Sets `name` on bodies with ids river, tributary-city, tributary-far and river-b; any other body is left alone.
 * In a Pittsburgh-like city (a 'river-b' body), the joined river keeps river A's name with probability
 * JOINED_KEEPS_A_NAME; otherwise 'river' gets `nameUpstream` (another stem) for its reach above `splitS`, the
 * chainage where river-b joins it.
 */
export function nameRivers(seed: number, bodies: WaterBody[]): void {
  const rng = makeRng(deriveSeed(seed, 'river-names'));
  const stems = RIVER_STEMS.slice();
  const forms = RIVER_FORMS.slice();
  for (let i = forms.length - 1; i > 0; i--) { const j = rng.int(0, i); const f = forms[i]; forms[i] = forms[j]; forms[j] = f; }
  NAMED_RIVERS.forEach((id, k) => {
    const body = bodies.find((b) => b.id === id);
    if (id === 'river-b' && !body) return; // Glasgow-like: no further draws, so their names never change
    const j = rng.int(0, stems.length - 1);
    const stem = stems.splice(j, 1)[0];
    if (body) body.name = forms[k % forms.length](stem);
  });
  const main = bodies.find((b) => b.id === 'river');
  const rb = bodies.find((b) => b.id === 'river-b');
  if (main && rb && !rng.chance(JOINED_KEEPS_A_NAME)) {
    const end = rb.centreline[rb.centreline.length - 1];
    let best = Infinity, s = 0, acc = 0;
    for (let i = 0; i < main.centreline.length; i++) {
      if (i > 0) acc += Math.sqrt((main.centreline[i].x - main.centreline[i - 1].x) ** 2 + (main.centreline[i].y - main.centreline[i - 1].y) ** 2);
      const d = (main.centreline[i].x - end.x) ** 2 + (main.centreline[i].y - end.y) ** 2;
      if (d < best) { best = d; s = acc; }
    }
    const stem = stems.splice(rng.int(0, stems.length - 1), 1)[0];
    main.nameUpstream = forms[NAMED_RIVERS.length % forms.length](stem);
    main.splitS = s;
  }
}

// ---- streets ----

type Weights = Partial<Record<StreetWord, number>>;
const BASE: Record<DistrictType, Weights> = {
  centre: { Street: 8, Road: 2, Place: 2, Square: 0.7, Gate: 0.5 },
  tenement: { Street: 8, Road: 3, Place: 2, Terrace: 1, Avenue: 1 },
  terrace: { Street: 4, Terrace: 4, Road: 3, Place: 2, Avenue: 2, Gardens: 1 },
  villa: { Avenue: 5, Road: 3, Drive: 3, Gardens: 2, Terrace: 1, Place: 1, Way: 0.5 },
  scheme: { Drive: 4, Road: 3, Place: 3, Avenue: 2, Gardens: 2, Court: 2, Way: 2 },
  estate: { Drive: 4, Way: 3, Avenue: 2, Gardens: 2, Court: 2, Place: 2, Road: 1 },
  industrial: { Road: 5, Street: 3, Way: 2, Place: 1 },
  docks: { Road: 4, Street: 4, Way: 1 },
  business_park: { Way: 4, Drive: 3, Road: 2, Court: 2, Place: 2, Avenue: 1 },
};
const SCALE: Record<DistrictType, number> = {
  centre: 5, tenement: 5, terrace: 5, villa: 7, scheme: 7, estate: 7, industrial: 12, docks: 12, business_park: 12,
};

interface Info { deadEnd: boolean; curv: number; grad: number; type: DistrictType }

/** Pick the street word from the road's class, shape and district. Close/Crescent/Brae only when their rule holds. */
function chooseWord(s: Street, info: Info, rng: Rng): StreetWord {
  if (s.cls === 'main') {
    const old = info.type === 'centre' || info.type === 'tenement';
    return rng.weighted<StreetWord>([['Road', 6], ['Street', old ? 3 : 1], ['Gate', old ? 1 : 0.3]]);
  }
  const w: Weights = s.cls === 'lane' ? { Lane: 5, Wynd: 3 } : { ...BASE[info.type] };
  const shortDead = info.deadEnd && s.length < CLOSE_MAX;
  if (shortDead) {
    w.Close = (w.Close ?? 0) + (s.cls === 'lane' ? 4 : 6);
    if (s.cls === 'lane') w.Court = 1;
  }
  if (s.cls !== 'lane') {
    if (info.grad >= BRAE_GRADIENT && s.length >= 60 && info.type !== 'centre') w.Brae = 8;
    if (info.curv < CRESCENT_CURVATURE && s.length >= 80 && s.length <= 700) {
      const resi = info.type === 'villa' || info.type === 'terrace' || info.type === 'scheme' || info.type === 'estate';
      w.Crescent = resi ? 6 : 1.5;
    }
  }
  for (const k of STREET_WORDS) if (CAP[k] !== undefined && s.length > CAP[k]!) delete w[k];
  if (!STREET_WORDS.some((k) => (w[k] ?? 0) > 0)) {
    const old = info.type === 'centre' || info.type === 'tenement';
    if (s.cls === 'lane') { w.Road = 3; w.Street = 2; }
    else { w.Road = 3; w.Street = old ? 3 : 1; w.Avenue = 1; if (!old) w.Drive = 2; }
  }
  const items = STREET_WORDS.filter((k) => (w[k] ?? 0) > 0).map((k) => [k, w[k]!] as [StreetWord, number]);
  return rng.weighted(items);
}

function dropSuffix(name: string): string {
  return name.replace(/^University of\s+/i, '').replace(/\s+(Station|Central|Canal|River|Park|Church|Kirk|University|College)$/i, '').trim();
}

const GENERIC_STEM: Record<Landmark['kind'], string> = {
  station: 'Station', canal: 'Canal', river: 'Riverside', church: 'Kirk', park: 'Park', university: 'University', college: 'College',
};
const CLAIM_R: Record<Landmark['kind'], number> = { station: 150, canal: 60, river: 70, church: 80, park: 100, university: 200, college: 200 };
/** Streets claimed for each district's own name. */
const DISTRICT_CLAIMS = 3;

/** A random-pool stem is not reused by a street within this distance (m) unless the two meet. */
const STEM_NEAR = 400;
/** Vertices closer than this (m) count as a shared node. */
const MEET = 0.5;

interface Box { minX: number; minY: number; maxX: number; maxY: number }
function bbox(line: Vec2[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of line) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  return { minX, minY, maxX, maxY };
}

/** Lines a and b come within r of each other but share no vertex (streets that meet share a node). */
function linesNear(a: Vec2[], ba: Box, b: Vec2[], bb: Box, r: number): boolean {
  if (ba.minX - bb.maxX > r || bb.minX - ba.maxX > r || ba.minY - bb.maxY > r || bb.minY - ba.maxY > r) return false;
  for (const p of a) for (const q of b) if (dist(p, q) < MEET) return false;
  for (const p of a) if (distToLine(p, b) < r) return true;
  for (const q of b) if (distToLine(q, a) < r) return true;
  return false;
}

function distToLine(p: Vec2, line: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = dist(p, { x: a.x + dx * k, y: a.y + dy * k });
    if (d < best) best = d;
  }
  return best;
}

/**
 * Name every street: sets name ("Mill Brae"), word and id (slug of the name; numeric suffix only on
 * a slug clash) and scale (5 m tenement/terrace/centre, 7 m villa/scheme/estate, 12 m business).
 * Full names are unique city-wide; a few streets take district or landmark stems ("Station Road",
 * "<District> Road"), the rest draw from a stem pool plus generated place names.
 * Motorway streets are exempt from the word rules: each is named "M<number>" (unique; word '';
 * longest first, numbers from shuffled blocks 81-89, then 91-99, 841-849).
 *
 * `roads` (optional extra argument) gives node degrees so dead-end streets can be Closes; without
 * it no street is treated as a dead end and edges are not relabelled. Returns the old->new street id map, to be applied to the
 * graph's edges with relabelEdges (streetnet); when `roads` is given the edges are relabelled here.
 */
export function nameStreets(
  seed: number, streets: Street[], districts: District[], t: Terrain, landmarks: Landmark[], roads?: RoadGraph, drawn?: Drawn['streets'],
): Map<string, string> {
  const rng = makeRng(deriveSeed(seed, 'street-names'));
  const dById = new Map<number, District>();
  for (const d of districts) dById.set(d.id, d);

  const infos: Info[] = streets.map((s) => {
    let deadEnd = false;
    if (roads && s.edgeIds.length) {
      const first = roads.edges[s.edgeIds[0]], last = roads.edges[s.edgeIds[s.edgeIds.length - 1]];
      const p0 = s.line[0], p1 = s.line[s.line.length - 1];
      const nodeAt = (e: typeof first, p: Vec2): number => {
        const a = roads.nodes[e.a], b = roads.nodes[e.b];
        return dist(a, p) <= dist(b, p) ? e.a : e.b;
      };
      deadEnd = roads.degree(nodeAt(first, p0)) === 1 || roads.degree(nodeAt(last, p1)) === 1;
    }
    return {
      deadEnd, curv: curvature(s.line), grad: meanGradient(t, s.line), type: dById.get(s.districtId)?.type ?? 'tenement',
    };
  });
  streets.forEach((s, i) => { s.scale = SCALE[infos[i].type]; });

  const names = new Set<string>();
  const done = new Uint8Array(streets.length);

  // Motorways: "M<number>", longest first.
  const mrng = makeRng(deriveSeed(seed, 'motorway-names'));
  const numbers: number[] = [];
  for (const [lo, hi] of MOTORWAY_BLOCKS) {
    const block: number[] = [];
    for (let n = lo; n <= hi; n++) block.push(n);
    for (let i = block.length - 1; i > 0; i--) {
      const j = mrng.int(0, i);
      const x = block[i]; block[i] = block[j]; block[j] = x;
    }
    numbers.push(...block);
  }
  const mways = streets.map((_, i) => i).filter((i) => streets[i].cls === 'motorway')
    .sort((a, b) => streets[b].length - streets[a].length || a - b);
  mways.forEach((i, k) => {
    const full = `M${numbers[k % numbers.length] + 1000 * Math.floor(k / numbers.length)}`;
    names.add(full);
    streets[i].name = full;
    streets[i].word = '';
    done[i] = 1;
  });
  const assign = (i: number, stem: string, word: StreetWord): boolean => {
    const full = `${stem} ${word}`;
    if (names.has(full) || isReal(full)) return false;
    names.add(full);
    streets[i].name = full;
    streets[i].word = word;
    done[i] = 1;
    return true;
  };

  // Landmarks: claim the nearest free street.
  const renamed: { s: Street; stem: string }[] = [];
  const order = landmarks.map((_, i) => i).sort((a, b) => landmarks[a].at.x - landmarks[b].at.x || landmarks[a].at.y - landmarks[b].at.y || a - b);
  for (const li of order) {
    const lm = landmarks[li];
    let best = -1, bd = CLAIM_R[lm.kind];
    for (let i = 0; i < streets.length; i++) {
      if (done[i]) continue;
      const d = distToLine(lm.at, streets[i].line);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) continue;
    const s = streets[best];
    const tries: [string, StreetWord][] = [
      [GENERIC_STEM[lm.kind], lm.kind === 'station' ? 'Road' : lm.kind === 'canal' ? 'Street' : chooseWord(s, infos[best], rng)],
      [dropSuffix(lm.name), chooseWord(s, infos[best], rng)],
    ];
    // a river's streets take its stem first ("Eskside Road"), the generic "Riverside" only as a fallback
    if (lm.kind === 'river') tries.reverse();
    for (const [stem, word] of tries) if (stem && assign(best, stem, word)) {
      if (lm.now && lm.now !== lm.name && stem === dropSuffix(lm.name)) renamed.push({ s, stem: STATION_WORDS.reduce((n, w) => n.replace(` ${w} Station`, ' Station'), lm.now).replace(/ (Station|Central)$/, '') });
      break;
    }
  }

  // Districts: their longest free streets carry the district's name.
  for (const d of districts) {
    const cand: number[] = [];
    for (let i = 0; i < streets.length; i++) if (!done[i] && streets[i].districtId === d.id && streets[i].length >= 60) cand.push(i);
    cand.sort((a, b) => streets[b].length - streets[a].length || a - b);
    let n = 0;
    for (const i of cand) {
      if (n >= DISTRICT_CLAIMS) break;
      if (assign(i, d.name, chooseWord(streets[i], infos[i], rng))) n++;
    }
  }

  // Streets by stem, so a random stem is not reused one block away (see nearSameStem).
  const byStem = new Map<string, number[]>();
  const noteStem = (i: number, stem: string): void => {
    const a = byStem.get(stem);
    if (a) a.push(i); else byStem.set(stem, [i]);
  };
  streets.forEach((s, i) => { if (done[i] && s.word) noteStem(i, s.name.slice(0, s.name.length - s.word.length - 1)); });
  const boxes = streets.map((s) => bbox(s.line));
  /** True if a street already named `stem` comes within STEM_NEAR of street i without meeting it. */
  const nearSameStem = (i: number, stem: string): boolean => {
    for (const j of byStem.get(stem) ?? []) if (linesNear(streets[i].line, boxes[i], streets[j].line, boxes[j], STEM_NEAR)) return true;
    return false;
  };

  const pool = STEM_POOL;
  const drawStem = (): { stem: string; random: boolean } => {
    const r = rng.next();
    if (r < 0.55) return { stem: rng.pick(pool), random: true };
    if (r < 0.85) return { stem: placeName(rng), random: true };
    return districts.length ? { stem: rng.pick(districts).name, random: false } : { stem: rng.pick(pool), random: true };
  };
  for (let i = 0; i < streets.length; i++) {
    if (done[i]) continue;
    const word = chooseWord(streets[i], infos[i], rng);
    let ok = false;
    for (let k = 0; k < 8 && !ok; k++) {
      const { stem, random } = drawStem();
      if (random && nearSameStem(i, stem)) continue;
      ok = assign(i, stem, word);
      if (ok) noteStem(i, stem);
    }
    for (let k = 0; !ok; k++) {
      const q = QUALIFIERS[rng.int(0, QUALIFIERS.length - 1)];
      const extra = k > 40 ? `${QUALIFIERS[rng.int(0, QUALIFIERS.length - 1)]} ` : '';
      ok = assign(i, `${extra}${q} ${drawStem().stem}`, word);
    }
  }

  const map = new Map<string, string>();
  const ids = new Set<string>();
  for (const s of streets) {
    const base = slug(s.name);
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    map.set(s.id, id);
    s.id = id;
  }
  // now that all are drawn, those that were named after a station take the name that it has; their ids stay, for what is drawn by them later
  const first = streets.map((s) => ({ name: s.name, stem: streetStem(s) }));
  const others = new Set(streets.filter((s) => !renamed.some((x) => x.s === s)).map((s) => s.name));
  for (const { s, stem } of renamed) {
    const word = [s.word, 'Road', 'Street', 'Avenue', 'Drive'].find((x) => !others.has(`${stem} ${x}`));
    if (word) { s.name = `${stem} ${word}`; s.word = word; }
    for (let i = 0; others.has(s.name); i++) s.name = `${QUALIFIERS[i % QUALIFIERS.length]} ${stem} ${s.word}`;
    others.add(s.name);
  }
  streets.forEach((s, i) => {
    s.name = sound(s.name);
    if (s.name !== first[i].name) drawn?.set(s.id, { now: { name: s.name, stem: streetStem(s) }, was: first[i] });
  });
  if (roads) relabelEdges(roads, map);
  return map;
}
