import { dist, pointAtChainage, polylineLength } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { datan2, dcos, dsin } from '../../core/dmath';
import { deriveSeed, makeRng } from '../../core/rng';
import { SpatialGrid } from '../../core/spatial';
import type { TransitRoute, TransitStop, University } from '../../model/types';
import type { Pipeline } from '../city';
import { segDist2 } from '../plotgeom';
import { stationDistrict } from '../names';
import { minRadius } from '../router';
import { buildWalkGraph, walkFrom } from '../../transit/walk';
import { HEADWAY, INTERCHANGE_M, UNDERGROUND_KMH, minutesAt } from '../transit';

/** Ring radius about the centre (m x k): reaches the central termini (about 800 m out at full size). */
export const LOOP_R = 1350;
/** Target station spacing (m x k). */
export const UG_SPACING = 600;
/** Extra ring slots over the target spacing. */
const SPARE_SLOTS = 3;
/** With fewer surviving stations there is no loop. */
export const UG_MIN_LOOP = 6;
/** No underground station this close to any rail track (m x k). */
export const UG_RAIL_CLEAR = 60;
/** Tunnel curve radius (m x k). */
export const UG_RADIUS = 150;
/** How far from the ring an anchor may pull a station (m x k). */
export const ANCHOR_REACH = 300;
/** A station that cannot stand at its ring point slides along the ring in these steps (m), up to half a spacing. */
const SLIDE_STEP = 25;
/** A station beside a rail stop stands at most this far off its entrance node, tried in these steps (m x k). */
const RAIL_SITE_OFF = 90;
const RAIL_SITE_STEP = 30;
/** An entrance is a road node within this distance of the station (m x k). */
const ENTRANCE_R = 250;
/** The track may run within LL_NEAR (m x k) of a low-level tunnel for at most LL_RUN (m x k): a crossing at >= 30 deg. */
const LL_NEAR = 25;
const LL_RUN = 160;
/** Sampling step (m) of the low-level clearance check. */
const LL_SAMPLE = 10;
/** The ring dips to a terminus over this bearing either side (degrees), linearly. */
const DIP_W = 50;
/** The ring passes this far beyond a main river's nearest point (m x k), tapering off over BULGE_W degrees of bearing either side, up to RIVER_CAP (m x k) from the centre. */
const RIVER_PAST = 250;
const BULGE_W = 45;
const RIVER_CAP = 1900;
/** Neighbouring stations at least this fraction of UG_SPACING apart; the line turns at most MAX_TURN degrees at a station. */
const MIN_SEP = 0.7;
const MAX_TURN = 70;
/** Track points every CURVE_SAMPLE (m x k); its radius is measured over RADIUS_SAMPLE (m x k, at least 10 m). */
const CURVE_SAMPLE = 20;
const RADIUS_SAMPLE = 50;
/** A crossing route runs between ends about CROSS_END x LOOP_R (x k) either side of the centre, each end within END_REACH (m x k) of that. */
const CROSS_END = 1.6;
const END_REACH = 500;
/** A crossing station whose target, or site, lies within SHARE_R (m x k) of an earlier route's station uses that station instead. */
const SHARE_R = 300;
/** Bearings tried for crossing routes (spread over half a turn), and how far apart (degrees) two crossers' bearings must be. */
const CROSS_TRIES = 8;
const CROSS_APART = 60;
/** Fallbacks for a map with no route yet: (end distance as a fraction of LOOP_R, fewest stations), tried in order. */
const FALLBACK_CROSS: [number, number][] = [[CROSS_END, 3], [1.2, 3], [0.9, 3]];
/** A loop with fewer stations than this after its passes gets plain ring stations added in its widest gaps. */
const UG_LOOP_MIN = 12;
/** A crossing route has at least this many stations. */
const CROSS_MIN = 4;
const LOOP_COLOUR = '#e8731a';
const CROSS_COLOURS = ['#2a7fd4', '#2fa35a'];
const TWO_PI = 2 * 3.141592653589793;

/**
 * The centripetal Catmull-Rom curve from b to c (a and d its neighbours), sampled about every `step` metres,
 * from b exactly to c exactly.
 */
export function catmullRom(a: Vec2, b: Vec2, c: Vec2, d: Vec2, step: number): Vec2[] {
  const knot = (p: Vec2, q: Vec2): number => Math.max(1e-6, Math.sqrt(dist(p, q)));
  const t0 = 0, t1 = knot(a, b), t2 = t1 + knot(b, c), t3 = t2 + knot(c, d);
  const mix = (p: Vec2, q: Vec2, ta: number, tb: number, t: number): Vec2 => {
    const u = (t - ta) / (tb - ta);
    return { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u };
  };
  const n = Math.max(2, Math.ceil(dist(b, c) / step));
  const out: Vec2[] = [{ x: b.x, y: b.y }];
  for (let i = 1; i < n; i++) {
    const t = t1 + ((t2 - t1) * i) / n;
    const a1 = mix(a, b, t0, t1, t), a2 = mix(b, c, t1, t2, t), a3 = mix(c, d, t2, t3, t);
    const b1 = mix(a1, a2, t0, t2, t), b2 = mix(a2, a3, t1, t3, t);
    out.push(mix(b1, b2, t1, t2, t));
  }
  out.push({ x: c.x, y: c.y });
  return out;
}

export interface UndergroundPlan { routes: TransitRoute[]; stops: TransitStop[] }

/**
 * A place a station may serve, best first by prio: 0 terminus or low-level station, 1 rail, 2 hub or campus core,
 * 3 high street, 4 parade.
 */
export interface Anchor { key: string; at: Vec2; prio: number; rail?: TransitStop; name?: string; campus?: boolean }
/** A sited station: where it stands, its entrance road node, and what it serves. */
interface Site { at: Vec2; entrance: number; anchor?: Anchor }

type Seg = [Vec2, Vec2];
function segGrid(size: number, polylines: Vec2[][]): SpatialGrid<Seg> {
  const g = new SpatialGrid<Seg>(size, 200);
  for (const pts of polylines) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      g.insert([a, b], { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    }
  }
  return g;
}
const within = (g: SpatialGrid<Seg>, p: Vec2, r: number): boolean => {
  for (const [a, b] of g.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
    if (segDist2(p.x, p.y, a.x, a.y, b.x, b.y) < r * r) return true;
  }
  return false;
};

/** Angle of v about c, in [0, 2pi) relative to `zero`. */
const relAngle = (v: Vec2, c: Vec2, zero: number): number => {
  let a = datan2(v.y - c.y, v.x - c.x) - zero;
  while (a < 0) a += TWO_PI;
  while (a >= TWO_PI) a -= TWO_PI;
  return a;
};
const adiff = (x: number, y: number): number => { let d = Math.abs(x - y) % TWO_PI; if (d > TWO_PI / 2) d = TWO_PI - d; return d; };

/** Where underground stations may stand, and the checks on track: shared by the loop and the crossing routes. */
interface Siting {
  k: number;
  anchors: Anchor[];
  /** A station at q: in bounds, dry, clear of rail track, with a same-bank entrance (or the one given); null if not. */
  site(q: Vec2, anchor?: Anchor, entrance?: number): Site | null;
  /** A station within the interchange walk of a rail stop, nearest `toward`, that `ok` accepts; null if none. */
  railSite(a: Anchor, toward: Vec2, ok: (q: Vec2) => boolean): Site | null;
  isTerminus(s: Site): boolean;
  /** Metres run alongside a low-level tunnel at the end of pts (from `carry` at its start); -1 past LL_RUN. */
  llRun(pts: Vec2[], carry: number): number;
}

/** Each university core as an anchor ranking with the shopping hub (prio 2): never above a rail station. */
export function campusAnchors(universities: University[]): { key: string; at: Vec2; prio: number; name: string; campus: true }[] {
  return universities.flatMap((u) => u.cores.map((c, i) => ({ key: `${u.id}:${i}`, at: c.at, prio: 2, name: c.name, campus: true as const })));
}

/** The places stations may serve: rail stops, then shopping areas, then campus cores (makeSiting sorts by prio). */
export function undergroundAnchors(p: Pipeline, railStops: TransitStop[]): Anchor[] {
  const anchors: Anchor[] = [];
  for (const s of railStops) {
    const st = p.rail.nodes[s.railNode!].station!;
    anchors.push({ key: s.id, at: s.at, prio: st.terminus || st.underground ? 0 : 1, rail: s });
  }
  const prioOf = { hub: 2, high_street: 3, parade: 4 } as const;
  for (const sh of p.shopping) {
    let best: Vec2[] | null = null, bl = -1;
    for (const id of sh.streetIds) {
      const st = p.streets.find((x) => x.id === id);
      if (st && st.line.length > 1) { const l = polylineLength(st.line); if (l > bl) { bl = l; best = st.line; } }
    }
    if (best) anchors.push({ key: sh.id, at: pointAtChainage(best, bl / 2).pt, prio: prioOf[sh.kind], name: sh.name });
  }
  anchors.push(...campusAnchors(p.universities));
  return anchors;
}

function makeSiting(p: Pipeline, railStops: TransitStop[]): Siting {
  const k = p.size / 15000;
  const w = p.w;
  const wg = buildWalkGraph(p.g);
  const railSegs = segGrid(p.size, p.rail.edges.map((e) => e.pts));
  const tunnelSegs = segGrid(p.size, p.rail.edges.filter((e) => e.tunnel).map((e) => e.pts));
  const clear = UG_RAIL_CLEAR * k;
  const walkable = new Uint8Array(p.g.nodes.length);
  for (const e of p.g.edges) if (e.cls !== 'motorway') { walkable[e.a] = 1; walkable[e.b] = 1; }
  const nodeGrid = new SpatialGrid<number>(p.size, 100);
  for (const n of p.g.nodes) if (walkable[n.id]) nodeGrid.insert(n.id, { minX: n.x, minY: n.y, maxX: n.x, maxY: n.y });
  const inBounds = (q: Vec2): boolean => q.x > 0 && q.y > 0 && q.x < p.size && q.y < p.size;
  const entranceFor = (q: Vec2): number => {
    const r = ENTRANCE_R * k;
    const cands = nodeGrid.query({ minX: q.x - r, minY: q.y - r, maxX: q.x + r, maxY: q.y + r })
      .map((id) => ({ id, d: dist(q, p.g.nodes[id]) })).filter((x) => x.d <= r)
      .sort((a, b) => a.d - b.d || a.id - b.id);
    const reg = w.region(q);
    for (const { id } of cands) {
      const n = p.g.nodes[id];
      if (w.region(n) === reg && !w.segmentWet(q, n)) return id;
    }
    return -1;
  };
  const site = (q: Vec2, anchor?: Anchor, entrance = -1): Site | null => {
    if (!inBounds(q) || w.isWater(q.x, q.y) || within(railSegs, q, clear)) return null;
    const e = entrance >= 0 ? entrance : entranceFor(q);
    return e < 0 ? null : { at: q, entrance: e, anchor };
  };
  // A station beside a rail stop is entered from a road node within the interchange walk of the stop's entrance and
  // stands at that node or up to RAIL_SITE_OFF (m x k) off it, clear of the track.
  const railSite = (a: Anchor, toward: Vec2, ok: (q: Vec2) => boolean): Site | null => {
    const reach = walkFrom(wg, a.rail!.entrance, INTERCHANGE_M - 1);
    const cands: { q: Vec2; node: number; d: number }[] = [];
    for (const id of reach.keys()) {
      const n = p.g.nodes[id];
      for (let r = 0; r <= RAIL_SITE_OFF * k + 1e-9; r += RAIL_SITE_STEP * k) {
        for (let j = 0; j < (r === 0 ? 1 : 8); j++) {
          const t = (j * TWO_PI) / 8;
          const q = { x: n.x + r * dcos(t), y: n.y + r * dsin(t) };
          cands.push({ q, node: id, d: dist(q, toward) });
        }
      }
    }
    cands.sort((x, y) => x.d - y.d || x.node - y.node || x.q.x - y.q.x || x.q.y - y.q.y);
    for (const { q, node } of cands) {
      if (!ok(q)) continue;
      const nd = p.g.nodes[node];
      if (w.region(nd) !== w.region(q) || w.segmentWet(q, nd)) continue;
      const s = site(q, a, node);
      if (s) return s;
    }
    return null;
  };
  const anchors = undergroundAnchors(p, railStops);
  const isTerminus = (x: Site): boolean => !!x.anchor?.rail && p.rail.nodes[x.anchor.rail.railNode!].station!.terminus;
  const llRun = (pts: Vec2[], carry: number): number => {
    let run = carry;
    for (let i = 1; i < pts.length; i++) {
      const l = dist(pts[i - 1], pts[i]);
      const n = Math.max(1, Math.ceil(l / LL_SAMPLE));
      for (let j = 1; j <= n; j++) {
        const q = { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * j) / n, y: pts[i - 1].y + ((pts[i].y - pts[i - 1].y) * j) / n };
        run = within(tunnelSegs, q, LL_NEAR * k) ? run + l / n : 0;
        if (run > LL_RUN * k) return -1;
      }
    }
    return run;
  };
  return { k, anchors, site, railSite, isTerminus, llRun };
}

/** The track's pieces between consecutive stations (closed: the last piece returns to the first), or the index of a station to drop. */
function trackPieces(sit: Siting, stations: Site[], closed: boolean): Vec2[][] | number {
  const k = sit.k, m = stations.length;
  const at = (i: number): Vec2 => {
    if (closed) return stations[(i + m) % m].at;
    // open ends: mirror the neighbour, so the curve leaves the end towards it
    if (i < 0) return { x: 2 * stations[0].at.x - stations[1].at.x, y: 2 * stations[0].at.y - stations[1].at.y };
    if (i >= m) return { x: 2 * stations[m - 1].at.x - stations[m - 2].at.x, y: 2 * stations[m - 1].at.y - stations[m - 2].at.y };
    return stations[i].at;
  };
  const pieces: Vec2[][] = [];
  let carry = 0;
  for (let i = 0; i < (closed ? m : m - 1); i++) {
    const j = (i + 1) % m;
    const pts = catmullRom(at(i - 1), at(i), at(i + 1), at(i + 2), CURVE_SAMPLE * k);
    const run = minRadius(pts, Math.max(10, RADIUS_SAMPLE * k)) >= UG_RADIUS * k ? sit.llRun(pts, carry) : -1;
    if (run < 0) return sit.isTerminus(stations[j]) || (!closed && j === m - 1) ? i : j;
    pieces.push(pts); carry = run;
  }
  return pieces;
}

/**
 * The loop round the centre: a ring that dips to the central termini and bulges past the main rivers, its stations
 * anchored on rail stations and shopping areas near the ring, else at the ring point; the track a closed curve
 * through them. Null if fewer than UG_MIN_LOOP stations survive.
 */
function planLoop(seed: number, p: Pipeline, sit: Siting, railStops: TransitStop[]): { stations: Site[]; pieces: Vec2[][] } | null {
  const k = sit.k;
  const c = p.centre;
  const R = LOOP_R * k;
  const rng = makeRng(deriveSeed(seed, 'underground'));
  const bearing = (q: Vec2): number => { let t = datan2(q.y - c.y, q.x - c.x); if (t < 0) t += TWO_PI; return t; };
  const termini = railStops.filter((s) => p.rail.nodes[s.railNode!].station!.terminus)
    .sort((x, y) => dist(x.at, c) - dist(y.at, c) || (x.id < y.id ? -1 : 1)).slice(0, 2);
  const bulges: { at: number; r: number }[] = [];
  for (const b of p.w.bodies) {
    if (b.id !== 'river' && b.id !== 'river-b') continue;
    let bi = 0, bd = Infinity;
    b.centreline.forEach((q, i) => { const d = dist(q, c); if (d < bd) { bd = d; bi = i; } });
    bulges.push({ at: bearing(b.centreline[bi]), r: Math.min(RIVER_CAP * k, bd + b.width[bi] / 2 + RIVER_PAST * k) });
  }
  const dipW = DIP_W * (TWO_PI / 360), bulgeW = BULGE_W * (TWO_PI / 360);
  const radiusAt = (t: number): number => {
    let r = R;
    for (const tm of termini) {
      const d = adiff(t, bearing(tm.at));
      if (d < dipW) r += (dist(tm.at, c) - R) * (1 - d / dipW);
    }
    for (const bg of bulges) {
      const d = adiff(t, bg.at);
      if (d < bulgeW) r = Math.max(r, R + (bg.r - R) * (1 - d / bulgeW));
    }
    return r;
  };
  let perimeter = 0;
  for (let i = 0; i < 360; i++) perimeter += (radiusAt((i * TWO_PI) / 360) * TWO_PI) / 360;
  // slots: a few more than the spacing gives, since water, track and sharp turns cost some (12-16 stations remain)
  const N = Math.min(16, Math.max(12, Math.round(perimeter / (UG_SPACING * k)) + SPARE_SLOTS));
  const sector = TWO_PI / N;
  // slot 0 sits on the nearest terminus's bearing (it is always served), else at a seeded angle
  const theta0 = termini.length ? bearing(termini[0].at) : rng.next() * sector;
  const ringPt = (a: number): Vec2 => { const r = radiusAt(theta0 + a); return { x: c.x + r * dcos(theta0 + a), y: c.y + r * dsin(theta0 + a) }; };
  /** Bearing from slot 0, in [-sector/2, 2pi - sector/2). */
  const angOf = (q: Vec2): number => { const a = relAngle(q, c, theta0); return a >= TWO_PI - sector / 2 ? a - TWO_PI : a; };

  // one station per slot: the termini on theirs first, then the best anchor near each other ring point, else the ring point
  const used = new Set<string>();
  const sites: (Site | null)[] = new Array(N).fill(null);
  for (const tm of termini) {
    const i = Math.round(relAngle(tm.at, c, theta0) / sector) % N;
    if (sites[i]) continue;
    const a = sit.anchors.find((x) => x.key === tm.id)!;
    const at = angOf(tm.at);
    const s = sit.railSite(a, tm.at, (q) => { const g = angOf(q); return g >= at - sector / 2 && g < at + sector / 2; });
    if (s) { sites[i] = s; used.add(a.key); }
  }
  for (let i = 0; i < N; i++) {
    if (sites[i]) continue;
    const a = i * sector, lo = a - sector / 2, hi = a + sector / 2;
    const inSlot = (q: Vec2): boolean => { const g = angOf(q); return g >= lo && g < hi; };
    const P = ringPt(a);
    const cands = sit.anchors.filter((x) => !used.has(x.key) && inSlot(x.at) && dist(x.at, P) <= ANCHOR_REACH * k)
      .sort((x, y) => x.prio - y.prio || dist(x.at, P) - dist(y.at, P) || (x.key < y.key ? -1 : 1));
    let s: Site | null = null;
    for (const x of cands) {
      s = x.rail ? sit.railSite(x, P, inSlot) : sit.site(x.at, x);
      if (s && !inSlot(s.at)) s = null;
      if (s) { used.add(x.key); break; }
    }
    for (let d = 0; !s && d <= (UG_SPACING * k) / 2; d += SLIDE_STEP) {
      for (const sg of d === 0 ? [0] : [1, -1]) {
        s = sit.site(ringPt(a + (sg * d) / radiusAt(theta0 + a)));
        if (s) break;
      }
    }
    sites[i] = s;
  }
  // neighbours (the closing pair included) at least MIN_SEP x spacing apart: of a pair too close, the station with the
  // weaker anchor (no anchor weakest; never a terminus) moves away within its slot, or is dropped if it cannot
  const minSep = MIN_SEP * UG_SPACING * k;
  let list = sites.map((s, i) => ({ s, slot: i })).filter((x): x is { s: Site; slot: number } => x.s !== null)
    .map((x) => ({ ...x, a: angOf(x.s.at) })).sort((x, y) => x.a - y.a || x.slot - y.slot);
  const turnOk = (a: Vec2, b: Vec2, d: Vec2): boolean =>
    adiff(datan2(b.y - a.y, b.x - a.x), datan2(d.y - b.y, d.x - b.x)) <= MAX_TURN * (TWO_PI / 360);
  /** A plain ring point in slot `slot`, nearest its centre, at least minSep from prev and next with no sharp turn there. */
  const resite = (slot: number, prev: Vec2, next: Vec2): Site | null => {
    const slotA = slot * sector;
    const inSlot = (q: Vec2): boolean => { const g = angOf(q); return g >= slotA - sector / 2 && g < slotA + sector / 2; };
    const step = SLIDE_STEP / radiusAt(theta0 + slotA);
    for (let d = 0; d <= sector / 2; d += step) {
      for (const sg of d === 0 ? [0] : [1, -1]) {
        const q = sit.site(ringPt(slotA + sg * d));
        if (q && inSlot(q.at) && dist(q.at, prev) >= minSep && dist(q.at, next) >= minSep && turnOk(prev, q.at, next)) return q;
      }
    }
    return null;
  };
  const weak = (x: Site): number => (sit.isTerminus(x) ? -1 : x.anchor ? x.anchor.prio : 99);
  for (let guard = 0; list.length >= 2 && guard < 4 * N; guard++) {
    const m = list.length;
    let i = -1;
    for (let j = 0; j < m && i < 0; j++) if (dist(list[j].s.at, list[(j + 1) % m].s.at) < minSep) i = j;
    if (i < 0) break;
    const j = (i + 1) % m;
    const wi = weak(list[i].s), wj = weak(list[j].s);
    if (wi < 0 && wj < 0) break; // two termini: leave them
    const v = wj > wi || (wj === wi) ? j : i; // the weaker; on a tie the later one
    const moved = resite(list[v].slot, list[(v + m - 1) % m].s.at, list[(v + 1) % m].s.at);
    if (moved) list[v] = { s: moved, slot: list[v].slot, a: angOf(moved.at) };
    else list = list.filter((_, t) => t !== v);
  }
  // where the line would turn too sharply (a zigzag), the station moves within its slot, else is dropped (never a
  // terminus); one pass over the stations as they stand (dropping as we go would cascade: each drop can make a new zigzag)
  {
    const m = list.length;
    const drop = new Set<number>();
    for (let i = 0; i < m; i++) {
      if (sit.isTerminus(list[i].s) || drop.has((i + m - 1) % m) || m - drop.size <= UG_MIN_LOOP) continue;
      const a = list[(i + m - 1) % m].s.at, b = list[i].s.at, d = list[(i + 1) % m].s.at;
      if (turnOk(a, b, d)) continue;
      const moved = list[i].slot >= 0 ? resite(list[i].slot, a, d) : null;
      if (moved) list[i] = { s: moved, slot: list[i].slot, a: angOf(moved.at) };
      else drop.add(i);
    }
    list = list.filter((_, j) => !drop.has(j));
  }
  // infill: below UG_LOOP_MIN stations, a plain ring station in the middle of the widest gap that will take one
  /** Positions the track pass dropped: the infill does not put them back. */
  const banned = new Set<string>();
  const pkey = (q: Vec2): string => `${q.x},${q.y}`;
  const infill = (): void => {
    const tried = new Set<string>();
    while (list.length < UG_LOOP_MIN) {
      const m = list.length;
      let gi = -1, gd = 0;
      for (let i = 0; i < m; i++) {
        const d = dist(list[i].s.at, list[(i + 1) % m].s.at);
        if (d >= 2 * minSep && d > gd && !tried.has(`${list[i].a}`)) { gd = d; gi = i; }
      }
      if (gi < 0) return;
      const A = list[gi], B = list[(gi + 1) % m];
      tried.add(`${A.a}`);
      const span = B.a > A.a ? B.a - A.a : B.a + TWO_PI - A.a;
      const step = SLIDE_STEP / radiusAt(theta0 + A.a + span / 2);
      let got: Site | null = null, ga = 0;
      for (let d = 0; !got && d < span / 2; d += step) {
        for (const sg of d === 0 ? [0] : [1, -1]) {
          let g = A.a + span / 2 + sg * d;
          const q = sit.site(ringPt(g));
          if (q && !banned.has(pkey(q.at)) && dist(q.at, A.s.at) >= minSep && dist(q.at, B.s.at) >= minSep && turnOk(A.s.at, q.at, B.s.at)) {
            if (g >= TWO_PI - sector / 2) g -= TWO_PI;
            got = q; ga = g;
            break;
          }
        }
      }
      if (got) list.splice(gi + 1, 0, { s: got, slot: -1, a: ga });
    }
  };
  infill();
  // the track: a closed centripetal Catmull-Rom curve through the stations (it cannot loop between two of them);
  // a piece tighter than the tunnel radius, or running along a low-level tunnel, drops a station (never a terminus)
  while (list.length >= UG_MIN_LOOP) {
    const stations = list.map((x) => x.s);
    const r = trackPieces(sit, stations, true);
    if (typeof r !== 'number') return { stations, pieces: r };
    if (sit.isTerminus(stations[r])) return null;
    banned.add(pkey(stations[r].at));
    list = list.filter((_, j) => j !== r);
    infill();
  }
  return null;
}

/** A station on a route: a site of its own, or an earlier route's station it shares (its index in `placed`). */
interface CrossStation { site: Site; shared?: number }

/**
 * A crossing route through the centre on `bearing`: ends near the rail stops (else shopping areas, else plain
 * points) about CROSS_END x LOOP_R out either side, stations spaced along the line between them, sharing earlier
 * routes' stations (`placed`) it passes. Null if it cannot be laid with CROSS_MIN stations or meets no rail station.
 */
function planCrossing(p: Pipeline, sit: Siting, bearing: number, placed: Site[], endF = CROSS_END, minN = CROSS_MIN): CrossStation[] | null {
  const k = sit.k, c = p.centre;
  const u = { x: dcos(bearing), y: dsin(bearing) };
  const D = endF * LOOP_R * k;
  const along = (q: Vec2): number => (q.x - c.x) * u.x + (q.y - c.y) * u.y;
  const point = (s: number): Vec2 => ({ x: c.x + u.x * s, y: c.y + u.y * s });
  const end = (sgn: number): Site | null => {
    const T = point(sgn * D);
    const near = (q: Vec2): boolean => dist(q, T) <= END_REACH * k;
    const cands = sit.anchors.filter((x) => near(x.at)).sort((x, y) => (x.rail ? 0 : 1) - (y.rail ? 0 : 1) || x.prio - y.prio || dist(x.at, T) - dist(y.at, T) || (x.key < y.key ? -1 : 1));
    for (const x of cands) {
      const s = x.rail ? sit.railSite(x, T, near) : sit.site(x.at, x);
      if (s) return s;
    }
    // no anchor: the first good point coming in along the line
    for (let d = 0; d <= END_REACH * k; d += SLIDE_STEP) {
      const s = sit.site(point(sgn * (D - d)));
      if (s) return s;
    }
    return null;
  };
  const nearestPlaced = (q: Vec2): number => {
    let best = -1, bd = SHARE_R * k;
    placed.forEach((ps, j) => { const d = dist(ps.at, q); if (d < bd) { bd = d; best = j; } });
    return best;
  };
  const A = end(-1), B = end(1);
  if (!A || !B) return null;
  const s0 = along(A.at), s1 = along(B.at);
  const spacing = UG_SPACING * k;
  const n = Math.max(1, Math.round((s1 - s0) / spacing));
  const stations: CrossStation[] = [{ site: A }];
  const used = new Set<string>([A.anchor?.key ?? '', B.anchor?.key ?? '']);
  for (let i = 1; i < n; i++) {
    const s = s0 + ((s1 - s0) * i) / n;
    const T = point(s);
    const inStep = (q: Vec2): boolean => Math.abs(along(q) - s) < spacing / 2;
    const share = nearestPlaced(T);
    if (share >= 0) { stations.push({ site: placed[share], shared: share }); continue; }
    const cands = sit.anchors.filter((x) => !used.has(x.key) && inStep(x.at) && dist(x.at, T) <= ANCHOR_REACH * k)
      .sort((x, y) => x.prio - y.prio || dist(x.at, T) - dist(y.at, T) || (x.key < y.key ? -1 : 1));
    let st: Site | null = null;
    for (const x of cands) {
      st = x.rail ? sit.railSite(x, T, inStep) : sit.site(x.at, x);
      if (st) { used.add(x.key); break; }
    }
    for (let d = 0; !st && d < spacing / 2; d += SLIDE_STEP) {
      for (const sg of d === 0 ? [0] : [1, -1]) { st = sit.site(point(s + sg * d)); if (st) break; }
    }
    if (st) {
      const sh = nearestPlaced(st.at);
      stations.push(sh >= 0 ? { site: placed[sh], shared: sh } : { site: st });
    }
  }
  stations.push({ site: B });
  // in order along the line, none closer than MIN_SEP x spacing to the one before (the ends stay)
  let list = stations.filter((x, i) => i === 0 || x.shared === undefined || x.shared !== stations[i - 1].shared);
  for (let i = 1; i < list.length;) {
    if (along(list[i].site.at) - along(list[i - 1].site.at) >= MIN_SEP * spacing) { i++; continue; }
    const drop = i === list.length - 1 ? i - 1 : i;
    if (drop === 0) return null;
    list = list.filter((_, j) => j !== drop);
  }
  for (;;) {
    if (list.length < minN) return null;
    const r = trackPieces(sit, list.map((x) => x.site), false);
    if (typeof r !== 'number') break;
    if (r === 0 || r === list.length - 1) return null;
    list = list.filter((_, j) => j !== r);
  }
  const railed = list.some((x) => x.site.anchor?.rail);
  return railed ? list : null;
}

/**
 * The underground: a loop round the centre, and at full size one or two crossing routes through it (a crossing
 * route in its place if no loop can be laid). Stations are dry, clear of rail track, with a same-bank entrance.
 */
export function planUnderground(seed: number, p: Pipeline, railStops: TransitStop[]): UndergroundPlan {
  const sit = makeSiting(p, railStops);
  const k = sit.k;
  const rng = makeRng(deriveSeed(seed, 'underground-cross'));
  const loop = planLoop(seed, p, sit, railStops);
  const lines: { stations: CrossStation[]; loop: boolean }[] = [];
  /** Every station placed so far, in stop order; a route's station either adds one or shares one. */
  const placed: Site[] = [];
  if (loop) {
    lines.push({ stations: loop.stations.map((s) => ({ site: s })), loop: true });
    placed.push(...loop.stations);
  }
  const want = loop ? (k >= 1 ? 1 + Math.floor(rng.next() * 2) : 0) : 1;
  const phase = rng.next() * (TWO_PI / 2);
  const bearings: number[] = [];
  for (let t = 0; t < CROSS_TRIES && bearings.length < want; t++) {
    const b = phase + (t * (TWO_PI / 2)) / CROSS_TRIES;
    if (bearings.some((x) => adiff(x, b) < CROSS_APART * (TWO_PI / 360) || adiff(x + TWO_PI / 2, b) < CROSS_APART * (TWO_PI / 360))) continue;
    const cr = planCrossing(p, sit, b, placed);
    if (cr) {
      bearings.push(b);
      lines.push({ stations: cr, loop: false });
      for (const x of cr) if (x.shared === undefined) placed.push(x.site);
    }
  }
  // a cramped map with no loop and no crossing route: shorter crossing routes, then ones of 3 stations
  for (const [endF, minN] of FALLBACK_CROSS) {
    if (lines.length) break;
    for (let t = 0; t < 2 * CROSS_TRIES; t++) {
      const cr = planCrossing(p, sit, phase + (t * (TWO_PI / 2)) / (2 * CROSS_TRIES), placed, endF, minN);
      if (cr) { lines.push({ stations: cr, loop: false }); break; }
    }
  }
  if (!lines.length) return { routes: [], stops: [] };

  // stops: loop stations u1.. in order, then each crossing route's own stations; shared ones list every route
  const nodeStreet = new Map<number, string>();
  for (const e of p.g.edges) {
    if (e.cls === 'motorway' || !e.streetId) continue;
    for (const n of [e.a, e.b]) if (!nodeStreet.has(n)) nodeStreet.set(n, e.streetId);
  }
  const taken = new Map<string, Vec2>();
  const nameFor = (s: Site): string => {
    const did = stationDistrict(s.at, p.centre, p.districts, p.districtAt);
    let name = p.districts.find((d) => d.id === did)?.name ?? 'Central';
    // a station at a campus core takes the core's name (its university or college) while it is free
    if (s.anchor?.campus && s.anchor.name && !taken.has(s.anchor.name)) name = s.anchor.name;
    if (taken.has(name)) {
      const sid = nodeStreet.get(s.entrance);
      const alt = s.anchor?.name ?? (sid ? p.streets.find((x) => x.id === sid)?.name : undefined);
      if (alt && !taken.has(alt)) name = alt;
    }
    if (taken.has(name)) {
      const o = taken.get(name)!;
      const dx = s.at.x - o.x, dy = s.at.y - o.y;
      const base = name;
      const dirs = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? [' East', ' West'] : [' West', ' East']) : (dy > 0 ? [' South', ' North'] : [' North', ' South']);
      name = `${base}${dirs[0]}`;
      for (let n = 2; taken.has(name); n++) name = `${base}${dirs[0]} ${n}`;
    }
    taken.set(name, s.at);
    return name;
  };
  // stops are made in `placed` order, so a shared station's index is its stop's
  const stops: TransitStop[] = [];
  const routes: TransitRoute[] = [];
  lines.forEach((ln, li) => {
    const id = `U${li + 1}`;
    const ids: string[] = [];
    for (const cs of ln.stations) {
      let st = cs.shared !== undefined ? stops[cs.shared] : undefined;
      if (!st) {
        st = { id: `u${stops.length + 1}`, name: nameFor(cs.site), at: cs.site.at, entrance: cs.site.entrance, routeIds: [] };
        stops.push(st);
      }
      st.routeIds.push(id);
      ids.push(st.id);
    }
    const pieces = trackPieces(sit, ln.stations.map((x) => x.site), ln.loop) as Vec2[][];
    const track: Vec2[] = [];
    for (const pc of pieces) for (let j = track.length ? 1 : 0; j < pc.length; j++) track.push(pc[j]);
    const first = stops.find((s) => s.id === ids[0])!, last = stops.find((s) => s.id === ids[ids.length - 1])!;
    routes.push({
      id, mode: 'underground', name: ln.loop ? 'Circle' : `${first.name} \u2013 ${last.name}`,
      colour: ln.loop ? LOOP_COLOUR : CROSS_COLOURS[(li - (loop ? 1 : 0)) % CROSS_COLOURS.length],
      stopIds: ids, loop: ln.loop, headway: HEADWAY.underground, track,
      minutes: pieces.map((pc) => minutesAt(polylineLength(pc), UNDERGROUND_KMH)),
    });
  });
  for (const s of stops) s.routeIds.sort();
  return { routes, stops };
}
