import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import type { University } from '../model/types';
import type { Pipeline } from './city';
import { heightAt } from './terrain';
import { isReal, placeName, riverStem } from './names';
import { SURNAMES } from './namedata';

/** Full-size map; distances below scale by k = size / FULL. */
const FULL = 15000;
/** Maps at least this size try both universities; smaller maps get at most one. */
const BOTH_FROM = 9000;
/** Core distance from the centre point for the old university (m x k). */
export const OLD_BAND: [number, number] = [1200, 4000];
/** How far beyond the centre district (m x k, from a centre-district road node) a merged core may sit. */
export const MERGED_REACH = 400;
/** A merged core keeps at least this far (m x k) from the centre point, clear of the hub. */
export const MERGED_MIN_C = 600;
/** Minimum distance (m x k) between the old core and any merged core. */
export const UNI_APART = 1500;
/** Distance band (m x k) between a merged university's first core and each further core. */
const COLLEGE_GAP: [number, number] = [200, 600];
/** Preferred distance (m x k) of a further college core from the first. */
const COLLEGE_AIM = 400;
/** How many first-core candidates the merged search tries before giving up. */
const FIRST_TRIES = 60;
/** District types the old university may sit in. */
const OLD_TYPES = new Set(['tenement', 'terrace', 'villa']);
/** Score jitter: breaks near-ties by seed without outweighing the site rules. */
const JITTER = 0.05;

type Core = University['cores'][number];
type Input = Pick<Pipeline, 'size' | 't' | 'w' | 'g' | 'centre' | 'districts' | 'districtAt'>;
interface Cand { node: number; at: Vec2; score: number }

/** Best first (score descending, then node id): a total order. */
const byScore = (a: Cand, b: Cand): number => b.score - a.score || a.node - b.node;

/**
 * Road nodes a campus core may sit on: at least three local or main roads meet there, and no motorway or bridge
 * touches it. Ascending node id.
 */
function candidateNodes(g: Input['g']): number[] {
  const out: number[] = [];
  for (const n of g.nodes) {
    if (g.isNodeRemoved(n.id)) continue;
    let ok = 0, bad = false;
    for (const eid of g.edgesAt(n.id)) {
      const e = g.edges[eid];
      if (e.cls === 'motorway' || e.bridge) { bad = true; break; }
      if (e.cls === 'local' || e.cls === 'main') ok++;
    }
    if (!bad && ok >= 3) out.push(n.id);
  }
  return out;
}

/** The old university's core: an inner housing district, preferring rising ground, the west and the middle of OLD_BAND. */
function oldSite(p: Input, nodes: number[], k: number, rng: Rng): Cand | null {
  const typeOf = new Map(p.districts.map((d) => [d.id, d.type] as const));
  const [lo, hi] = [OLD_BAND[0] * k, OLD_BAND[1] * k];
  const mid = (lo + hi) / 2, half = (hi - lo) / 2;
  const ok: { node: number; at: Vec2; r: number; h: number }[] = [];
  for (const id of nodes) {
    const n = p.g.nodes[id];
    const r = dist(n, p.centre);
    if (r < lo || r > hi) continue;
    if (!OLD_TYPES.has(typeOf.get(p.districtAt(n.x, n.y)) ?? '')) continue;
    ok.push({ node: id, at: { x: n.x, y: n.y }, r, h: heightAt(p.t, n.x, n.y) });
  }
  if (!ok.length) return null;
  let hMin = Infinity, hMax = -Infinity;
  for (const c of ok) { hMin = Math.min(hMin, c.h); hMax = Math.max(hMax, c.h); }
  const hSpan = hMax - hMin || 1;
  const cands: Cand[] = ok.map((c) => ({
    node: c.node, at: c.at,
    score: (c.h - hMin) / hSpan + (p.centre.x - c.at.x) / hi + (1 - Math.abs(c.r - mid) / half) + JITTER * rng.next(),
  }));
  return cands.sort(byScore)[0];
}

/**
 * The merged university's cores: the first at the edge of the centre district (away from the old core where there is
 * a choice), then one or two more 200-600 m x k from it. Null when no first core has a companion.
 */
function mergedSites(p: Input, nodes: number[], k: number, old: Cand | null, rng: Rng): Cand[] | null {
  const centreIds = new Set(p.districts.filter((d) => d.type === 'centre').map((d) => d.id));
  const rings = p.districts.filter((d) => centreIds.has(d.id)).map((d) => [...d.polygon, d.polygon[0]]);
  if (!rings.length) return null;
  const inCentre = (v: Vec2): boolean => centreIds.has(p.districtAt(v.x, v.y));
  const reach = MERGED_REACH * k;
  const eligible: { node: number; at: Vec2 }[] = [];
  for (const id of nodes) {
    const n = p.g.nodes[id];
    if (dist(n, p.centre) < MERGED_MIN_C * k) continue;
    if (old && dist(n, old.at) < UNI_APART * k) continue;
    if (!inCentre(n) && !p.g.nodesNear(n, reach).some((o) => inCentre(p.g.nodes[o]))) continue;
    eligible.push({ node: id, at: { x: n.x, y: n.y } });
  }
  if (eligible.length < 2) return null;
  const oldDir = old ? { x: old.at.x - p.centre.x, y: old.at.y - p.centre.y } : null;
  const oldLen = oldDir ? Math.sqrt(oldDir.x * oldDir.x + oldDir.y * oldDir.y) || 1 : 1;
  const firsts: Cand[] = eligible.map((c) => {
    let edge = Infinity;
    for (const ring of rings) edge = Math.min(edge, projectToPolyline(ring, c.at).dist);
    let away = 0;
    if (oldDir) {
      const dx = c.at.x - p.centre.x, dy = c.at.y - p.centre.y;
      away = -(dx * oldDir.x + dy * oldDir.y) / ((Math.sqrt(dx * dx + dy * dy) || 1) * oldLen);
    }
    return { node: c.node, at: c.at, score: -edge / reach + 0.5 * away + JITTER * rng.next() };
  }).sort(byScore);
  const want = rng.int(2, 3);
  const [gLo, gHi] = [COLLEGE_GAP[0] * k, COLLEGE_GAP[1] * k];
  const jit = eligible.map(() => JITTER * rng.next());
  for (const first of firsts.slice(0, FIRST_TRIES)) {
    const cores: Cand[] = [first];
    while (cores.length < want) {
      const next = eligible
        .map((c, i): Cand | null => {
          const d = dist(c.at, first.at);
          if (d < gLo || d > gHi || cores.some((o) => dist(o.at, c.at) < gLo)) return null;
          return { node: c.node, at: c.at, score: -Math.abs(d - COLLEGE_AIM * k) / (COLLEGE_AIM * k) + jit[i] };
        })
        .filter((c): c is Cand => c !== null)
        .sort(byScore)[0];
      if (!next) break;
      cores.push(next);
    }
    if (cores.length >= 2) return cores;
  }
  return null;
}

/** The merged university's regional name: "University of Strath<river stem>", else a seeded place name. */
function mergedName(p: Input, oldName: string, rng: Rng): string {
  const river = p.w.bodies.find((b) => b.id === 'river');
  const ok = (n: string): boolean => n !== oldName && !isReal(n);
  if (river?.name) {
    const n = `University of Strath${riverStem(river.name).toLowerCase()}`;
    if (ok(n)) return n;
  }
  for (;;) {
    const n = `University of ${placeName(rng)}`;
    if (ok(n)) return n;
  }
}

/** Names for the merged university's further cores: "Royal College" or "<Surname> College", all distinct. */
function collegeNames(count: number, rng: Rng): string[] {
  const out: string[] = [];
  const pool = SURNAMES.filter((s) => !isReal(`${s} College`));
  while (out.length < count) {
    const n = out.length === 0 && rng.chance(0.5) ? 'Royal College' : `${rng.pick(pool)} College`;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * Choose the city's universities and their cores. At size >= 9000 (x 15000 full) the old university ('U1', named
 * after the city) is tried, then the merged one ('U2', a regional name); below that, the old one if a site is found,
 * else the merged one. A university with no site is left out; this never throws.
 */
export function chooseCampusSites(seed: number, p: Input, cityName: string): University[] {
  const rng = makeRng(deriveSeed(seed, 'campus-sites'));
  const k = p.size / FULL;
  const nodes = candidateNodes(p.g);
  const out: University[] = [];
  const old = oldSite(p, nodes, k, rng);
  const oldName = `University of ${cityName}`;
  if (old) out.push({ id: 'U1', name: oldName, kind: 'old', cores: [{ name: oldName, at: old.at, node: old.node }] });
  if (old && p.size < BOTH_FROM) return out;
  const merged = mergedSites(p, nodes, k, old, rng);
  if (merged) {
    const name = mergedName(p, oldName, rng);
    const names = [name, ...collegeNames(merged.length - 1, rng)];
    const cores: Core[] = merged.map((c, i) => ({ name: names[i], at: c.at, node: c.node }));
    out.push({ id: 'U2', name, kind: 'merged', cores });
  }
  return out;
}
