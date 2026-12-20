import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { quadCentre } from './plotgeom';
import type { Box } from './plotgeom';
import { SPEC, TAU } from './plotspec';
import type { SInfo } from './plotspec';
import type { PlotWorld } from './plotworld';
import { SUBJECTS, SURNAMES } from './namedata';
import { isReal } from './names';
import type { Campus, CampusUse, DistrictType } from '../model/types';

/** Full-size map; campus distances scale by k = size / FULL. */
const FULL = 15000;
/** Core radius (m x k) around each campus core: the main building, library, union and sports centre aim inside it. */
export const CORE_R = { old: 250, merged: 150 };
/** Spread radius (m x k): the outermost non-hall building from its nearest core. */
export const SPREAD_R = { old: 650, merged: 350 };
/** Department buildings wanted at full size (drawn per university; the spec band is 8-15 old, 6-10 merged). */
const DEPTS = { old: [9, 13], merged: [7, 9] } as const;
/** Halls wanted (old 3-5, merged 2-3); out of these, 1-2 old-university halls go out into the city at sizes from FAR_FROM. */
const HALLS = { old: [3, 5], merged: [2, 3] } as const;
/** Maps at least this size send halls out into housing districts. */
const FAR_FROM = 9000;
/** Far halls: distance band (m x k) from every core, and the district types they may stand in. */
const FAR_BAND: [number, number] = [600, 1500];
const FAR_TYPES: ReadonlySet<DistrictType> = new Set<DistrictType>(['tenement', 'terrace', 'scheme']);
/** Edge halls: distance band from the nearest core, as fractions of SPREAD_R, and the district types they may stand in. */
const EDGE_BAND: [number, number] = [0.75, 1.3];
const EDGE_TYPES: ReadonlySet<DistrictType> = new Set<DistrictType>(['centre', 'tenement', 'terrace', 'villa', 'scheme', 'estate']);
/** Main building and library footprints (m): larger than SPEC.university, passed as explicit dims. */
const MAIN_W: [number, number] = [60, 90], MAIN_D: [number, number] = [40, 60];
const LIB_W: [number, number] = [35, 50], LIB_D: [number, number] = [35, 50];
/** Chainage step (m) between candidate frontages. */
const STEP = 8;
/** Fixed retry limits: candidates tried nearest-first, and draws for the weighted and far placements. */
const NEAR_TRIES = 600;
const SPREAD_DRAWS = 500;
const FAR_DRAWS = 60;
const FAR_LOCAL = 25;
/** Chance that a department building houses a second subject (the first department always does). */
const TWO_SUBJECTS_P = 0.3;
/** Chance that a department building is named after its subject rather than a person. */
const SUBJECT_NAME_P = 0.6;
/** Hall beds: footprint area x floors / BED_AREA, clamped to BEDS. */
const BED_AREA = 20;
const BEDS: [number, number] = [150, 400];

/** A frontage to try: chainage of the plot middle on one side of a street, and its distance from the aim point. */
interface Cand { si: SInfo; sm: number; sd: 1 | -1; d: number }
interface Dims { w: number; d: number; sb: number }

const byDist = (a: Cand, b: Cand): number => a.d - b.d || a.si.order - b.si.order || a.sm - b.sm || b.sd - a.sd;

function shuffle<T>(a: T[], r: Rng): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = r.int(0, i); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}

/** "Royal College" -> "Royal College Building"; "<Surname> College" -> "<Surname> Building". */
export function collegeBuildingName(college: string): string {
  return college === 'Royal College' ? 'Royal College Building' : college.replace(/ College$/, ' Building');
}

/** Street name without its street word ("Murano Street" -> "Murano"), or the whole name when that leaves nothing. */
function streetStem(si: SInfo): string {
  const { name, word } = si.st;
  return word && name.endsWith(` ${word}`) && name.length > word.length + 1 ? name.slice(0, -word.length - 1) : name;
}

/**
 * Campus buildings for every university, placed after stations and before schools, high streets and the frontage
 * walk, so ordinary plots fill in around them. Per university: a main building at each core, then a library, union
 * and sports centre by the main core, then departments (nearest first, then out to SPREAD_R with weight 1 - d / R),
 * then halls at the campus edge and (old university, large maps) out in housing districts. Every building goes
 * through makeQuad -> fits -> commit like any plot; one that finds no room is skipped, never forced.
 */
export function placeCampuses(w: PlotWorld): void {
  const { ctx } = w;
  if (!ctx.universities.length) return;
  const r = makeRng(deriveSeed(w.base, 'campus-plots'));
  const k = ctx.size / FULL;
  // building counts shrink on maps below 9000 (k 0.6): a small campus has less room within its scaled radii
  const scale = Math.min(1, k / 0.6);
  const colleges = new Set(ctx.universities.flatMap((u) => u.cores.slice(1).map((c) => c.name.replace(/ College$/, ''))));
  const surnames = shuffle(SURNAMES.filter((s) => !colleges.has(s) && !isReal(`${s} Building`)), r);
  const used = new Set<string>();
  const surname = (suffix: string): string => {
    while (surnames.length) {
      const n = `${surnames.pop()!} ${suffix}`;
      if (!used.has(n)) return n;
    }
    for (let i = 2; ; i++) if (!used.has(`${suffix} ${i}`)) return `${suffix} ${i}`;
  };

  /** Candidate frontages within reach of `at` (local and main streets), nearest first. */
  const frontages = (at: Vec2, reach: number, width: number): Cand[] => {
    const ids = new Set<string>();
    w.edgesIn({ minX: at.x - reach, minY: at.y - reach, maxX: at.x + reach, maxY: at.y + reach }, (id) => {
      const sid = ctx.roads.edges[id].streetId;
      if (sid !== undefined) ids.add(sid);
      return false;
    });
    const out: Cand[] = [];
    for (const sid of [...ids].sort()) {
      const si = w.infoById.get(sid);
      if (!si || (si.st.cls !== 'local' && si.st.cls !== 'main')) continue;
      const L = si.line.length;
      for (let s = width / 2 + 1; s <= L - width / 2 - 1; s += STEP) {
        const d = dist(si.line.at(s), at);
        if (d > reach) continue;
        out.push({ si, sm: s, sd: 1, d }, { si, sm: s, sd: -1, d });
      }
    }
    return out.sort(byDist);
  };

  /** Try one frontage: free chainage, footprint centre accepted by `ok`, and every PlotWorld check. */
  const attempt = (c: Cand, dm: Dims, ok: (p: Vec2, did: number) => boolean): { q: Vec2[]; box: Box; did: number } | null => {
    const a = c.sm - dm.w / 2, b = c.sm + dm.w / 2;
    if (a < 0 || b > c.si.line.length) return null;
    for (const f of w.forbidFor(c.si, c.sd)) if (f[0] < b && f[1] > a) return null;
    const q = w.makeQuad(c.si, c.sm, c.sd, dm.w, dm.d, dm.sb);
    const m = quadCentre(q);
    const did = ctx.districtAt(m.x, m.y);
    if (did < 0 || !ok(m, did)) return null;
    const box = w.fits(c.si, q);
    return box ? { q, box, did } : null;
  };

  const place = (c: Cand, dm: Dims, hit: { q: Vec2[]; box: Box; did: number }, name: string, campus: Campus): void => {
    const plot = w.commit(c.si, hit.q, hit.box, campus.use === 'halls' ? 'halls' : 'university', c.sd, c.sm - dm.w / 2, c.sm + dm.w / 2, hit.did, name);
    plot.campus = campus;
    used.add(name);
  };

  /** The nearest candidate that fits, trying each dims there before moving out (closeness beats size); true when placed. */
  const nearest = (cands: Cand[], dims: Dims[], ok: (p: Vec2, did: number) => boolean, name: string, campus: Campus): boolean => {
    for (let i = 0; i < cands.length && i < NEAR_TRIES; i++) {
      for (const dm of dims) {
        const hit = attempt(cands[i], dm, ok);
        if (hit) { place(cands[i], dm, hit, name, campus); return true; }
      }
    }
    return false;
  };

  const dimsOf = (W: readonly [number, number], D: readonly [number, number], sb: readonly [number, number]): Dims[] => {
    const first = { w: r.range(W[0], W[1]), d: r.range(D[0], D[1]), sb: r.range(sb[0], sb[1]) };
    return [first, { w: W[0], d: D[0], sb: sb[0] }];
  };
  const uni = SPEC.university, hallSpec = SPEC.halls;

  for (const u of ctx.universities) {
    const spread = SPREAD_R[u.kind] * k, core = CORE_R[u.kind] * k;
    const nearCore = (p: Vec2): number => Math.min(...u.cores.map((c) => dist(c.at, p)));
    const inSpread = (p: Vec2): boolean => nearCore(p) <= spread;
    const subjects = shuffle([...SUBJECTS], r);
    const deal = (n: number): string[] => subjects.splice(0, Math.min(n, subjects.length));
    const campus = (use: CampusUse, departments: string[] = [], beds = 0): Campus => ({ universityId: u.id, use, departments, beds });

    // main building at each core; a college whose main finds no room lends its name to a nearby department
    const collegeNames: { name: string; at: Vec2 }[] = [];
    u.cores.forEach((c, ci) => {
      const name = ci === 0 ? (u.kind === 'old' ? 'Main Building' : surname('Building')) : collegeBuildingName(c.name);
      const cands = frontages(c.at, spread, MAIN_W[0]);
      const ok = nearest(cands, dimsOf(MAIN_W, MAIN_D, uni.sb), inSpread, name, campus('main', deal(u.kind === 'old' ? 2 : 1)));
      if (!ok && ci > 0) collegeNames.push({ name, at: c.at });
    });

    // library, union and sports centre by the main core: inside CORE_R if anything fits there, else anywhere within SPREAD_R
    const main = u.cores[0].at;
    const coreCands = frontages(main, spread, uni.w[0]);
    const inCore = (p: Vec2): boolean => dist(p, main) <= core;
    const atCore = (dims: Dims[], name: string, c: Campus): boolean =>
      nearest(coreCands, dims, inCore, name, c) || nearest(coreCands, dims, inSpread, name, c);
    atCore(dimsOf(LIB_W, LIB_D, uni.sb), surname('Library'), campus('library'));
    atCore(dimsOf(uni.w, uni.d, uni.sb), surname('Student Centre'), campus('union'));
    atCore(dimsOf(uni.w, uni.d, uni.sb), surname('Sports Centre'), campus('sports'));

    // departments: the first ones nearest a core (round the cores), the rest spread out with weight 1 - d / SPREAD_R
    const want = Math.max(3, Math.round(r.int(DEPTS[u.kind][0], DEPTS[u.kind][1]) * scale));
    const byCore = u.cores.map((c) => frontages(c.at, spread, uni.w[0]));
    let made = 0;
    const deptName = (subs: string[]): string => {
      const n = `${subs[0]} Building`;
      return !r.chance(SUBJECT_NAME_P) || !subs.length || used.has(n) ? surname('Building') : n;
    };
    const nextDept = (): { name: string; c: Campus } => {
      const subs = deal(made === 0 || r.chance(TWO_SUBJECTS_P) ? 2 : 1);
      return { name: deptName(subs), c: campus('department', subs) };
    };
    for (const col of collegeNames) {
      if (made >= want) break;
      const subs = deal(made === 0 ? 2 : 1);
      if (nearest(frontages(col.at, spread, uni.w[0]), dimsOf(uni.w, uni.d, uni.sb), inSpread, col.name, campus('department', subs))) made++;
    }
    for (let i = 0; i < Math.min(2, want) && made < want; i++) {
      const d = nextDept();
      if (nearest(byCore[i % byCore.length], dimsOf(uni.w, uni.d, uni.sb), inSpread, d.name, d.c)) made++;
    }
    let pending = made < want ? nextDept() : null;
    for (let t = 0; t < SPREAD_DRAWS && pending; t++) {
      const list = byCore[t % byCore.length];
      if (!list.length) continue;
      const c = list[r.int(0, list.length - 1)];
      if (!r.chance(1 - c.d / spread)) continue;
      const dm = { w: r.range(uni.w[0], uni.w[1]), d: r.range(uni.d[0], uni.d[1]), sb: r.range(uni.sb[0], uni.sb[1]) };
      const hit = attempt(c, dm, inSpread);
      if (!hit) continue;
      place(c, dm, hit, pending.name, pending.c);
      made++;
      pending = made < want ? nextDept() : null;
    }
    if (pending) subjects.unshift(...pending.c.departments); // nothing is recorded for a building never placed

    // halls: some out in nearby housing districts (old university, large maps), the rest at the campus edge
    const hallsWant = Math.max(1, Math.round(r.int(HALLS[u.kind][0], HALLS[u.kind][1]) * scale));
    const hallDims = (): Dims => ({ w: r.range(hallSpec.w[0], hallSpec.w[1]), d: r.range(hallSpec.d[0], hallSpec.d[1]), sb: r.range(hallSpec.sb[0], hallSpec.sb[1]) });
    const hallName = (si: SInfo): string | null => {
      const n = `${streetStem(si)} Halls`;
      return used.has(n) || isReal(n) ? null : n;
    };
    const hallCampus = (dm: Dims): Campus => {
      const beds = Math.round(Math.min(BEDS[1], Math.max(BEDS[0], (dm.w * dm.d * r.int(5, 8)) / BED_AREA)));
      return campus('halls', [], beds);
    };
    let halls = 0;
    if (u.kind === 'old' && ctx.size >= FAR_FROM) {
      const farWant = Math.min(hallsWant - 1, r.int(1, 2));
      const [lo, hi] = [FAR_BAND[0] * k, FAR_BAND[1] * k];
      const farOk = (p: Vec2, did: number): boolean => {
        const d = nearCore(p);
        const t = w.dById.get(did)?.type;
        return d >= lo && d <= hi && t !== undefined && FAR_TYPES.has(t);
      };
      let far = 0;
      for (let t = 0; t < FAR_DRAWS && far < farWant; t++) {
        const a = r.next() * TAU, rad = r.range(lo + 50 * k, hi - 100 * k);
        const at = { x: main.x + dcos(a) * rad, y: main.y + dsin(a) * rad };
        const dm = hallDims();
        let n = 0;
        for (const c of frontages(at, 120, dm.w)) {
          if (n++ >= FAR_LOCAL) break;
          const name = hallName(c.si);
          if (!name) continue;
          const hit = attempt(c, dm, farOk);
          if (hit) { place(c, dm, hit, name, hallCampus(dm)); far++; break; }
        }
      }
      halls += far;
    }
    const [eLo, eHi] = [EDGE_BAND[0] * spread, EDGE_BAND[1] * spread];
    const edgeOk = (p: Vec2, did: number): boolean => {
      const d = nearCore(p);
      const t = w.dById.get(did)?.type;
      return d >= eLo && d <= eHi && t !== undefined && EDGE_TYPES.has(t);
    };
    const edgeCands = u.cores.map((c) => frontages(c.at, eHi, hallSpec.w[0]).filter((x) => x.d >= eLo - 60));
    for (let t = 0; t < SPREAD_DRAWS && halls < hallsWant; t++) {
      const list = edgeCands[t % edgeCands.length];
      if (!list.length) continue;
      const c = list[r.int(0, list.length - 1)];
      const name = hallName(c.si);
      if (!name) continue;
      const dm = hallDims();
      const hit = attempt(c, dm, edgeOk);
      if (hit) { place(c, dm, hit, name, hallCampus(dm)); halls++; }
    }
  }
}
