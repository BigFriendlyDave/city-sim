import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { subUnits, TENEMENT_CLOSE_W } from '../gen/units';
import type { City, Plot } from '../model/types';
import { ROLE_CHILD, ROLE_HEAD, ROLE_PARENT, ROLE_PARTNER } from '../people/types';
import type { Population } from '../people/types';
import type { Door, FloorPlan, Rect, Room, RoomKind } from './types';

// Floor plans, made on demand from (city, register, plot, dwelling); nothing is stored.
//
// 1. The dwelling's outline: a rectangle in the plot's local frame (x along the frontage, y into the plot) cut from
//    the building by type: tenement landings of 2 or 3 flats around a 3 m close/stair at the centre front; flats,
//    towers and halls as rows of flat modules either side of a 2 m corridor; a flat above a shop over a 2 m stair
//    strip; houses as a building rectangle set back on the plot (the plot itself includes the garden).
// 2. The room programme from the type, the outline's area and the household (bedrooms, kitchen or kitchen-living).
// 3. A spine layout: a hall (corridor) runs from the front door; rooms stand in one column beside it or two columns
//    either side, with an optional room across its far end. Each column's rooms get heights proportional to their
//    target areas, never below their minimum area or width. Every room touches the hall, so every room has a door
//    onto it. All four orientations of the spine and each corridor position are tried and the best scoring
//    (closest to target areas, least corridor, fewest long thin rooms) wins. A house's floors share one spine, so
//    the stair sits in the hall and the landing above it.
// 4. Sleepers: the cheapest arrangement found by exhaustive search (households are at most 8 people). Couples share,
//    children pair (same sex if either is over 10), anyone else has a room of their own; with fewer bedrooms than
//    that, people share (at most 3 to a room, related people first) and, as a last resort, one adult sleeps on a sofa
//    bed in the living room. The dwelling keeps the bedrooms it was built with, plus only as many as it takes for
//    everyone to fit that way at all (a household of 6 in a one-bedroom flat gets a second).
//
// Randomness: only building-level choices (flat module sizes, tenement and house depths, villa floors, a semi's box
// room) are drawn, from makeRng(plot.seed ^ deriveSeed(city.seed, 'home')) -- the per-dwelling home seed with no
// dwelling term -- so every flat in a building agrees on them. The layout itself needs no per-dwelling draw.

type Edge = 'front' | 'back' | 'left' | 'right';
interface Site {
  outline: Rect;
  /** Where the front door may go: an edge of the outline and a range along it (x for front/back, y for left/right). */
  entrance: { edge: Edge; a0: number; a1: number };
  floor0: number;
  floors: number;
  kind: FloorPlan['kind'];
  frontage: FloorPlan['frontage'];
  /** Bedrooms the dwelling was built with. */
  bedrooms: number;
  separateKitchen: boolean;
  /** Ground-floor rooms beyond living and kitchen (dining, utility, a study as a box room). */
  extras: RoomKind[];
  /** A box room upstairs. */
  boxRoom: boolean;
  /** Multiplier on target room areas: bigger houses have bigger rooms. */
  scale: number;
}

interface Spec { kind: RoomKind; target: number; min: number; dim: number }

/** Minimum area (m²) and minimum width (m) by room kind. */
const MIN: Record<RoomKind, [number, number]> = {
  living: [10, 2.6], kitchen: [5, 1.8], kitchen_living: [12, 2.6], bedroom: [6, 2.2], study_bedroom: [6, 2.2],
  bathroom: [2.5, 1.5], hall: [0, 0.9], dining: [7, 2.4], utility: [2.5, 1.3], box_room: [4, 1.8],
};
/** Target areas (m²) by room kind; the first bedroom targets MAIN_BEDROOM. */
const TARGET: Record<RoomKind, number> = {
  living: 16, kitchen: 9, kitchen_living: 20, bedroom: 9, study_bedroom: 9, bathroom: 4.5, hall: 0, dining: 11,
  utility: 4, box_room: 5.5,
};
const MAIN_BEDROOM = 12.5;
/** Order of rooms along a column from the front door. */
const ORDER: Record<RoomKind, number> = {
  hall: 0, living: 1, kitchen_living: 2, dining: 3, kitchen: 4, utility: 5, bathroom: 6, bedroom: 7, study_bedroom: 8, box_room: 9,
};

/** Rooms that may stand across the far end of the hall (not a bathroom, utility room or box room). */
const END_KINDS = new Set<RoomKind>(['living', 'kitchen_living', 'kitchen', 'dining', 'bedroom', 'study_bedroom']);
/** Small rooms that open off a lobby rather than stretch across a wide column, and the lobby's least width. */
const LOBBY_KINDS = new Set<RoomKind>(['bathroom', 'utility', 'box_room']);
const LOBBY_MIN = 0.9;
const CORRIDOR = 1.1;
const HALLS_CORRIDOR = 1.2;
const COL_MIN = 2.2;
const DOOR_W = 0.8;
/** Depth of a three-door tenement's landing at the centre front; the middle flat lies behind it. */
const TENEMENT_STAIR_DEPTH = 3.5;
const BLOCK_CORRIDOR = 2;
const SHOP_STAIR = 2;
const MAX_PER_ROOM = 3;
/** Long thin rooms are penalised: ASPECT_WEIGHT x (length / width - 2)², beyond 2. */
const ASPECT_WEIGHT = 2;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function plotFrame(p: Plot): { W: number; D: number } {
  const f = p.footprint;
  return {
    W: Math.sqrt((f[1].x - f[0].x) ** 2 + (f[1].y - f[0].y) ** 2),
    D: Math.sqrt((f[3].x - f[0].x) ** 2 + (f[3].y - f[0].y) ** 2),
  };
}

const flatBedrooms = (area: number): number => (area < 50 ? 1 : area < 80 ? 2 : 3);

function flatSite(outline: Rect, entrance: Site['entrance'], floor: number, kitchenAlways: boolean): Site {
  const area = outline.w * outline.h;
  return {
    outline, entrance, floor0: floor, floors: 1, kind: 'flat', frontage: 'close', bedrooms: flatBedrooms(area),
    separateKitchen: kitchenAlways || area >= 55, extras: [], boxRoom: false, scale: 1,
  };
}

/**
 * A row-of-modules building (flats block, tower, halls): flat modules fw x fd, m to a row, one row either side of a
 * corridor (or one row if the plot is too shallow). Flat `d`'s outline, front door range and floor.
 */
function moduleSlot(W: number, D: number, fw: number, fd: number, m: number, d: number): { outline: Rect; entrance: Site['entrance']; floor: number } {
  fw = Math.min(fw, W);
  const rows = D >= 2 * fd + BLOCK_CORRIDOR ? 2 : 1;
  if (rows === 1) fd = Math.max(1, Math.min(fd, D - BLOCK_CORRIDOR));
  m = clamp(m, 1, Math.max(1, Math.floor(W / fw)));
  const k = rows * m;
  const floor = Math.floor(d / k), s = d % k, row = Math.floor(s / m), col = s % m;
  const x = (W - m * fw) / 2 + col * fw;
  if (row === 0) return { outline: { x, y: 0, w: fw, h: fd }, entrance: { edge: 'back', a0: x, a1: x + fw }, floor };
  return { outline: { x, y: fd + BLOCK_CORRIDOR, w: fw, h: fd }, entrance: { edge: 'front', a0: x, a1: x + fw }, floor };
}

function siteOf(p: Plot, d: number, residents: number, b: Rng): Site {
  const { W, D } = plotFrame(p);
  switch (p.type) {
    case 'tenement': {
      const units = subUnits(p);
      const [fs, ds] = (units[d] ?? '0/1').split('/');
      const floor = Number(fs), door = Number(ds);
      // counted on the first floor: a station's host is a flat short on the ground floor
      const doors = units.filter((u) => u.startsWith('1/')).length;
      const Db = Math.min(D, 12.2 + b.next() * 1.3);
      if (doors <= 2) {
        const s = (W - TENEMENT_CLOSE_W) / 2;
        return door === 1
          ? flatSite({ x: 0, y: 0, w: s, h: Db }, { edge: 'right', a0: 0, a1: Db }, floor, true)
          : flatSite({ x: W - s, y: 0, w: s, h: Db }, { edge: 'left', a0: 0, a1: Db }, floor, true);
      }
      const t = W / 3, sd = Math.min(TENEMENT_STAIR_DEPTH, Db / 3);
      if (door === 1) return flatSite({ x: 0, y: 0, w: t, h: Db }, { edge: 'right', a0: 0, a1: sd }, floor, true);
      if (door === 2) return flatSite({ x: t, y: sd, w: t, h: Db - sd }, { edge: 'front', a0: t, a1: 2 * t }, floor, true);
      return flatSite({ x: 2 * t, y: 0, w: t, h: Db }, { edge: 'left', a0: 0, a1: sd }, floor, true);
    }
    case 'flats': case 'tower': {
      const fw = 6.5 + b.next() * 2.5, fd = 7 + b.next() * 2.4;
      const rows = D >= 2 * fd + BLOCK_CORRIDOR ? 2 : 1;
      const m = p.type === 'tower' ? 4 : Math.ceil(p.dwellings / (rows * 3));
      const s = moduleSlot(W, D, fw, fd, m, d);
      return flatSite(s.outline, s.entrance, s.floor, false);
    }
    case 'halls': {
      const fd = Math.min((D - BLOCK_CORRIDOR) / 2, 11);
      const s = moduleSlot(W, D, 9.5, fd, 99, d);
      return {
        outline: s.outline, entrance: s.entrance, floor0: s.floor, floors: 1, kind: 'halls_flat', frontage: 'close',
        bedrooms: Math.max(1, residents), separateKitchen: false, extras: [], boxRoom: false, scale: 1,
      };
    }
    case 'shop_with_flats': {
      // at least 6 m deep where the plot allows; on a shallow plot the stair strip shrinks and the flat takes the rest
      const stair = Math.min(SHOP_STAIR, D * 0.2);
      const L = Math.min(Math.max(6, (55 + b.next() * 25) / W), D - stair);
      return flatSite({ x: 0, y: stair, w: W, h: L }, { edge: 'front', a0: 0, a1: W }, 1 + d, false);
    }
    default: {
      // houses: a building rectangle set back on the plot
      const house = p.type === 'semi' || p.type === 'detached' || p.type === 'villa' ? p.type : 'terrace';
      let o: Rect, floors = 2, bedrooms: number, extras: RoomKind[] = [], boxRoom = false, scale = 1;
      if (house === 'terrace') {
        o = { x: 0, y: 0, w: W, h: Math.min(D, 8 + b.next() * 2) };
        bedrooms = b.chance(0.4) ? 3 : 2;
      } else if (house === 'semi') {
        const y = Math.min(3, D * 0.1);
        o = { x: 0, y, w: Math.max(Math.min(W, 6), W - 1.5), h: Math.min(D - y, 8.5 + b.next() * 1.5) };
        bedrooms = 3;
        boxRoom = b.chance(0.4);
        scale = 1.1;
      } else if (house === 'detached') {
        const y = Math.min(4, D * 0.1), w = Math.max(Math.min(W, 7), Math.min(W - 3, 9 + b.next() * 3));
        o = { x: (W - w) / 2, y, w, h: Math.min(D - y, 8.5 + b.next() * 2.5) };
        bedrooms = b.chance(0.5) ? 4 : 3;
        if (b.chance(0.5)) extras = ['dining'];
        scale = 1.25;
      } else {
        const y = Math.min(6, D * 0.1), w = Math.max(Math.min(W, 8), Math.min(W - 6, 11 + b.next() * 3));
        o = { x: (W - w) / 2, y, w, h: Math.min(D - y, 10 + b.next() * 2.5) };
        floors = b.chance(0.4) ? 3 : 2;
        bedrooms = (floors === 3 ? 5 : 4) + (b.chance(0.3) ? 1 : 0);
        extras = ['dining', 'utility', 'box_room'];
        scale = 1.5;
      }
      return {
        outline: o, entrance: { edge: 'front', a0: o.x, a1: o.x + o.w }, floor0: 0, floors, kind: 'house', frontage: 'street',
        bedrooms, separateKitchen: true, extras, boxRoom, scale,
      };
    }
  }
}

const spec = (kind: RoomKind, relax: number, target = TARGET[kind], scale = 1): Spec =>
  ({ kind, target: target * scale, min: MIN[kind][0] * relax, dim: MIN[kind][1] * relax });

/**
 * Rooms per floor (hall excluded) for `B` bedrooms. Level 0 is the full programme; level 1 merges kitchen and living
 * and drops extras; level 2 also drops a second bathroom; level 3 relaxes every minimum (a fallback that should
 * never be needed).
 */
function programme(s: Site, B: number, level: number): Spec[][] {
  const relax = level >= 3 ? 0.25 : 1;
  const sp = (kind: RoomKind, target = TARGET[kind]): Spec => spec(kind, relax, target, s.scale);
  const beds = (n: number, first: boolean): Spec[] =>
    Array.from({ length: n }, (_, i) => sp('bedroom', first && i === 0 ? MAIN_BEDROOM : TARGET.bedroom));
  const kitchen = (): Spec[] => (s.separateKitchen && level === 0 ? [sp('living'), sp('kitchen')] : [sp('kitchen_living')]);
  const box = (): Spec[] => (s.boxRoom && level === 0 ? [sp('box_room')] : []);
  if (s.kind === 'halls_flat') {
    const study = Array.from({ length: B }, () => sp('study_bedroom'));
    const baths = B >= 4 && level < 2 ? 2 : 1;
    return [[sp('kitchen_living', 14 + 2 * B), ...Array.from({ length: baths }, () => sp('bathroom')), ...study]];
  }
  if (s.kind === 'flat') return [[...kitchen(), sp('bathroom'), ...beds(B, true)]];
  const ground = [...kitchen(), ...(level === 0 ? s.extras.map((k) => sp(k)) : [])];
  if (s.floors === 2) return [ground, [sp('bathroom'), ...beds(B, true), ...box()]];
  const b1 = Math.ceil(B / 2);
  return [ground, [sp('bathroom'), ...beds(b1, true)], [...beds(B - b1, false), ...(level < 2 ? [sp('bathroom')] : []), ...box()]];
}

// ---- the spine solver, in an inner frame: the corridor runs along +v from v = 0, at u in [cx, cx + c]

interface Geo { o: number; A: number; B: number; cx: number; c: number; ent: { edge: 'bottom' | 'left' | 'right'; a0: number; a1: number } | null }
interface Box { u: number; v: number; du: number; dv: number; door: [number, number] }
/** A placed room; `lobby` is a small inner hall between it and the corridor (its `door` then opens onto the lobby). */
interface Placed extends Box { spec: Spec; lobby?: Box }
interface FloorSolution { placed: Placed[]; L: number; score: number }

/** Heights for rooms in a column of width w and length L, or null if they cannot fit. */
function columnHeights(specs: Spec[], w: number, L: number): number[] | null {
  if (!specs.length) return [];
  let sumMin = 0;
  const m = specs.map((s) => { const h = Math.max(s.dim, s.min / w); sumMin += h; return h; });
  if (sumMin > L + 1e-9) return null;
  for (const s of specs) if (w < s.dim - 1e-9) return null;
  const t = specs.map((s) => Math.max(s.target, 0.1) / w);
  const fixed = specs.map(() => false);
  for (let iter = 0; iter <= specs.length; iter++) {
    let rest = L, tw = 0;
    specs.forEach((_, i) => { if (fixed[i]) rest -= m[i]; else tw += t[i]; });
    if (tw <= 0) break;
    const lam = rest / tw;
    let changed = false;
    specs.forEach((_, i) => { if (!fixed[i] && lam * t[i] < m[i]) { fixed[i] = true; changed = true; } });
    if (!changed) return specs.map((_, i) => (fixed[i] ? m[i] : lam * t[i]));
  }
  // every room at its minimum: stretch the last one to fill the column
  const h = m.slice();
  h[h.length - 1] += L - sumMin;
  return h;
}

/** Specs that compare equal here are identical (same kind and target), so the (stable) order cannot change a plan. */
const byOrder = (a: Spec, b: Spec): number => ORDER[a.kind] - ORDER[b.kind] || b.target - a.target;

/**
 * A floor's score (lower is better): each room's area against its target, relative to the floor's overall ratio of
 * area to target (spare space should be shared out evenly, not given to one room), long thin rooms, and corridor.
 */
function floorScore(placed: Placed[], corridorShare: number): number {
  let area = 0, target = 0;
  for (const p of placed) { area += p.du * p.dv; target += Math.max(1, p.spec.target); }
  const k = Math.max(1, area / target);
  let score = corridorShare * 3;
  for (const p of placed) {
    const aspect = Math.max(p.du, p.dv) / Math.max(1e-6, Math.min(p.du, p.dv));
    score += Math.abs((p.du * p.dv) / Math.max(1, p.spec.target) - k) / k + (aspect > 2 ? ASPECT_WEIGHT * (aspect - 2) ** 2 : 0);
  }
  return score;
}

function placeColumn(specs: Spec[], u0: number, w: number, L: number, doorU: number): Placed[] | null {
  const sorted = specs.slice().sort(byOrder);
  const h = columnHeights(sorted, w, L);
  if (!h) return null;
  let v = 0;
  return sorted.map((s, i) => { const p = withLobby(s, u0, v, w, h[i], doorU); v += h[i]; return p; });
}

/**
 * A room filling a band of a column (u0..u0 + w, v..v + h) with its door at u = doorU. A small room (bathroom,
 * utility, box room) in a band much wider than deep would be a long strip: it keeps a sensible width at the far side
 * and the rest of the band, next to the corridor, becomes a lobby it opens off.
 */
function withLobby(s: Spec, u0: number, v: number, w: number, h: number, doorU: number): Placed {
  const mid = v + h / 2;
  if (LOBBY_KINDS.has(s.kind) && w / h > 2.6) {
    const bw = Math.max(s.dim, s.min / h, Math.min(w - LOBBY_MIN, Math.max(h * 1.5, s.target / h)));
    const lw = w - bw;
    if (lw >= LOBBY_MIN - 1e-9) {
      const nearLow = Math.abs(doorU - u0) < 1e-9; // the corridor is on the column's low-u side
      const lu = nearLow ? u0 : u0 + bw, ru = nearLow ? u0 + lw : u0;
      return { spec: s, u: ru, v, du: bw, dv: h, door: [nearLow ? ru : ru + bw, mid], lobby: { u: lu, v, du: lw, dv: h, door: [doorU, mid] } };
    }
  }
  return { spec: s, u: u0, v, du: w, dv: h, door: [doorU, mid] };
}

/** Split specs between two columns: greedy by load (height needed) into the lighter column. */
function split(specs: Spec[], wl: number, wr: number, key: (s: Spec, w: number) => number): [Spec[], Spec[]] {
  const sorted = specs.slice().sort((a, b) => b.target - a.target || ORDER[a.kind] - ORDER[b.kind]);
  const l: Spec[] = [], r: Spec[] = [];
  let hl = 0, hr = 0;
  for (const s of sorted) {
    const okL = wl >= s.dim, okR = wr >= s.dim;
    const nl = hl + key(s, wl), nr = hr + key(s, wr);
    if (okL && (!okR || nl <= nr)) { l.push(s); hl = nl; } else { r.push(s); hr = nr; }
  }
  return [l, r];
}

function solveFloor(g: Geo, specs: Spec[]): FloorSolution | null {
  const { A, B, cx, c } = g;
  const centre = cx > 1e-9 && cx + c < A - 1e-9;
  let best: FloorSolution | null = null;
  // end-room candidates: none, or one of the three largest rooms that may stand across the corridor's end
  const cands: (number | -1)[] = [-1];
  specs.map((s, i) => [s.target, i] as const).filter(([, i]) => END_KINDS.has(specs[i].kind))
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, 3).forEach(([, i]) => cands.push(i));
  for (const ei of cands) {
    const es = ei >= 0 ? specs[ei] : null;
    const rest = es ? specs.filter((_, i) => i !== ei) : specs;
    const eOpts: number[] = [];
    if (es) {
      if (A < es.dim) continue;
      const emin = Math.max(es.dim, es.min / A), emax = B - 1.2;
      if (emin > emax) continue;
      eOpts.push(clamp(es.target / A, emin, emax));
      if (eOpts[0] > emin + 1e-9) eOpts.push(emin);
    } else eOpts.push(0);
    for (const e of eOpts) {
      const L = B - e;
      if (g.ent && g.ent.edge !== 'bottom' && Math.min(g.ent.a1, L) - Math.max(g.ent.a0, 0) < Math.min(DOOR_W, g.ent.a1 - g.ent.a0) - 1e-9) continue;
      const layouts: Placed[][] = [];
      if (!centre) {
        const u0 = cx < 1e-9 ? c : 0, w = A - c, du = cx < 1e-9 ? c : A - c;
        const col = rest.length ? placeColumn(rest, u0, w, L, du) : [];
        if (col) layouts.push(col);
      } else {
        const wl = cx, wr = A - cx - c;
        for (const key of [(s: Spec, w: number) => s.target / w, (s: Spec, w: number) => Math.max(s.dim, s.min / w)]) {
          const [ls, rs] = split(rest, wl, wr, key);
          if (rest.length >= 2 && (!ls.length || !rs.length)) continue;
          const l = placeColumn(ls, 0, wl, L, cx), r = placeColumn(rs, cx + c, wr, L, cx + c);
          if (l && r) layouts.push([...l, ...r]);
        }
      }
      for (const lay of layouts) {
        const placed = es ? [...lay, { spec: es, u: 0, v: L, du: A, dv: e, door: [cx + c / 2, L] as [number, number] }] : lay;
        const score = floorScore(placed, (c * L) / (A * B));
        if (!best || score < best.score - 1e-9) best = { placed, L, score };
      }
    }
  }
  return best;
}

// ---- orientations: inner (u, v) <-> plot-local (x, y) for an outline

function toInner(o: number, r: Rect, x: number, y: number): [number, number] {
  switch (o) {
    case 0: return [x - r.x, y - r.y];
    case 1: return [x - r.x, r.y + r.h - y];
    case 2: return [y - r.y, x - r.x];
    default: return [y - r.y, r.x + r.w - x];
  }
}
function toOuter(o: number, r: Rect, u: number, v: number): [number, number] {
  switch (o) {
    case 0: return [r.x + u, r.y + v];
    case 1: return [r.x + u, r.y + r.h - v];
    case 2: return [r.x + v, r.y + u];
    default: return [r.x + r.w - v, r.y + u];
  }
}
function rectOuter(o: number, r: Rect, u: number, v: number, du: number, dv: number): Rect {
  const [x1, y1] = toOuter(o, r, u, v), [x2, y2] = toOuter(o, r, u + du, v + dv);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** Every spine geometry the outline and the front door allow. Houses' upper floors reuse the ground floor's. */
function geometries(s: Site, c: number): Geo[] {
  const r = s.outline, out: Geo[] = [];
  const e = s.entrance;
  const p0: [number, number] = e.edge === 'front' ? [e.a0, r.y] : e.edge === 'back' ? [e.a0, r.y + r.h] : e.edge === 'left' ? [r.x, e.a0] : [r.x + r.w, e.a0];
  const p1: [number, number] = e.edge === 'front' ? [e.a1, r.y] : e.edge === 'back' ? [e.a1, r.y + r.h] : e.edge === 'left' ? [r.x, e.a1] : [r.x + r.w, e.a1];
  for (let o = 0; o < 4; o++) {
    const A = o < 2 ? r.w : r.h, B = o < 2 ? r.h : r.w;
    if (A < c + 0.5 || B < 1.5) continue;
    const [u0, v0] = toInner(o, r, p0[0], p0[1]), [u1, v1] = toInner(o, r, p1[0], p1[1]);
    const eps = 1e-6;
    let ent: Geo['ent'];
    if (Math.abs(v0) < eps && Math.abs(v1) < eps) ent = { edge: 'bottom', a0: Math.min(u0, u1), a1: Math.max(u0, u1) };
    else if (Math.abs(u0) < eps && Math.abs(u1) < eps) ent = { edge: 'left', a0: Math.min(v0, v1), a1: Math.max(v0, v1) };
    else if (Math.abs(u0 - A) < eps && Math.abs(u1 - A) < eps) ent = { edge: 'right', a0: Math.min(v0, v1), a1: Math.max(v0, v1) };
    else continue; // the door is on the far edge: the opposite orientation covers it
    const dw = Math.min(DOOR_W, ent.a1 - ent.a0);
    const cxs: number[] = [];
    if (ent.edge === 'bottom') {
      const lo = Math.max(COL_MIN, ent.a0 + dw - c), hi = Math.min(A - c - COL_MIN, ent.a1 - dw);
      // the corridor centred, or off centre so that one column suits small rooms and the other large ones
      if (lo <= hi + 1e-9) for (const f of [0.5, 0.35, 0.65]) {
        const cx = clamp((A - c) * f, lo, Math.max(lo, hi));
        if (!cxs.some((x) => Math.abs(x - cx) < 0.05)) cxs.push(cx);
      }
      if (Math.min(c, ent.a1) - Math.max(0, ent.a0) >= dw - 1e-9) cxs.push(0);
      if (Math.min(A, ent.a1) - Math.max(A - c, ent.a0) >= dw - 1e-9) cxs.push(A - c);
    } else cxs.push(ent.edge === 'left' ? 0 : A - c);
    for (const cx of cxs) out.push({ o, A, B, cx, c, ent });
  }
  return out;
}

interface Solved { geo: Geo; floors: FloorSolution[]; score: number }

function solve(s: Site, prog: Spec[][], c: number): Solved | null {
  let best: Solved | null = null;
  for (const g of geometries(s, c)) {
    const floors: FloorSolution[] = [];
    let score = 0;
    for (let f = 0; f < prog.length; f++) {
      // upper floors have no front door: the landing may end anywhere
      const sol = solveFloor(f === 0 ? g : { ...g, ent: null }, prog[f]);
      if (!sol) break;
      floors.push(sol);
      score += sol.score;
    }
    if (floors.length === prog.length && (!best || score < best.score - 1e-9)) best = { geo: g, floors, score };
  }
  return best;
}

/** A last resort that cannot fail: the hall along the front, every room a strip behind it. */
function fallback(s: Site, prog: Spec[][]): Solved {
  const r = s.outline, c = Math.min(CORRIDOR, r.h / 4);
  const g: Geo = { o: 2, A: r.h, B: r.w, cx: 0, c, ent: { edge: 'left', a0: 0, a1: r.w } };
  const floors = prog.map((specs) => {
    const w = r.h - c, n = Math.max(1, specs.length);
    return { placed: specs.map((sp, i) => ({ spec: sp, u: c, v: (i * r.w) / n, du: w, dv: r.w / n, door: [c, ((i + 0.5) * r.w) / n] as [number, number] })), L: r.w, score: 0 };
  });
  // in frame 2 the hall (u in [0, c]) runs along the front edge, which holds the front door
  return { geo: g, floors, score: 0 };
}

// ---- sleepers

interface Who { i: number; role: number; age: number; sex: number }

const isChild = (w: Who): boolean => w.role === ROLE_CHILD && w.age < 18;
const isCoupleRole = (w: Who): boolean => w.role === ROLE_HEAD || w.role === ROLE_PARTNER;
const isFamily = (w: Who): boolean => isCoupleRole(w) || w.role === ROLE_CHILD || w.role === ROLE_PARENT;

/** Splitting the couple, a third person in a room, and the sofa bed (the last resort). */
const COUPLE_APART = 20, THIRD = 4, SOFA = 12;

/** What it costs for two people to share a bedroom (negative: they would rather). */
function pairCost(a: Who, b: Who): number {
  if (isCoupleRole(a) && isCoupleRole(b)) return -2;
  if (isChild(a) && isChild(b)) return a.sex === b.sex || (a.age <= 10 && b.age <= 10) ? -1 : 6;
  const kid = isChild(a) ? a : isChild(b) ? b : null;
  if (kid) {
    const other = kid === a ? b : a;
    if (isCoupleRole(other)) return kid.age <= 4 ? 1 : 5;
    return isFamily(other) ? 4 : 9;
  }
  const related = isFamily(a) && isFamily(b);
  if (a.sex === b.sex) return related ? 3 : 4;
  return related ? 5 : 9;
}

/**
 * The cheapest arrangement of the household in at most B bedrooms (at most 3 to a room) and at most one sofa bed
 * (an adult): an exhaustive search over set partitions, households being at most 8 people. Ties keep the first
 * found, so the result is deterministic. Null when nobody can be fitted.
 */
function assign(people: Who[], B: number): { rooms: Who[][]; sofa: Who | null } | null {
  const n = people.length;
  const room: Who[][] = [];
  let sofa: Who | null = null;
  let best: { rooms: Who[][]; sofa: Who | null } | null = null, bestCost = Infinity;
  const head = people.findIndex((w) => w.role === ROLE_HEAD), partner = people.findIndex((w) => w.role === ROLE_PARTNER);
  const where = new Array<number>(n).fill(-2); // room index, -1 sofa
  const step = (k: number, cost: number): void => {
    if (k === n) {
      const c = cost + (head >= 0 && partner >= 0 && (where[head] !== where[partner] || where[head] < 0) ? COUPLE_APART : 0);
      if (c < bestCost - 1e-9) { bestCost = c; best = { rooms: room.map((r) => r.slice()), sofa }; }
      return;
    }
    const w = people[k];
    for (let r = 0; r < room.length; r++) {
      if (room[r].length >= MAX_PER_ROOM) continue;
      let add = room[r].length === MAX_PER_ROOM - 1 ? THIRD : 0;
      for (const o of room[r]) add += pairCost(w, o);
      room[r].push(w); where[k] = r;
      step(k + 1, cost + add);
      room[r].pop();
    }
    if (room.length < B) { room.push([w]); where[k] = room.length - 1; step(k + 1, cost); room.pop(); }
    if (!sofa && w.age >= 18) { sofa = w; where[k] = -1; step(k + 1, cost + SOFA); sofa = null; }
    where[k] = -2;
  };
  step(0, 0);
  return best;
}

// ---- the plan

export function planLayout(city: City, pop: Population, plotIndex: number, dwelling: number): FloorPlan {
  const plot = city.plots[plotIndex];
  if (!plot || !Number.isInteger(dwelling) || dwelling < 0 || dwelling >= plot.dwellings) throw new RangeError(`no dwelling ${dwelling} at plot ${plotIndex}`);
  const people: Who[] = [];
  if (plotIndex + 1 < pop.homeKey.length) {
    const k = pop.homeKey[plotIndex] + dwelling;
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) people.push({ i, role: pop.role[i], age: pop.age[i], sex: pop.sex[i] });
  }
  const homeSeed = deriveSeed(city.seed, 'home');
  // Deliberately without the per-dwelling term (Math.imul(dwelling + 1, 0x9e3779b1)): these are building-level draws,
  // so every flat in a building gets the same module sizes and depths and the flats stack and tile. Anything drawn per
  // dwelling (furniture, belongings: Task 2) must use the plan's full per-dwelling seed formula with its own sub-label.
  const building = makeRng((plot.seed ^ homeSeed) >>> 0);
  const site = siteOf(plot, dwelling, people.length, building);
  const halls = site.kind === 'halls_flat';
  const c = halls ? HALLS_CORRIDOR : CORRIDOR;

  // bedrooms: as built, more only if the household cannot otherwise fit (3 to a room and one sofa bed)
  let need = 1;
  if (!halls) while (need < people.length && !assign(people, need)) need++;
  let B = halls ? site.bedrooms : Math.max(site.bedrooms, need);
  let solved: Solved | null = null;
  let prog: Spec[][] = [];
  for (;;) {
    for (let level = 0; level <= 2 && !solved; level++) { prog = programme(site, B, level); solved = solve(site, prog, c); }
    if (solved || B <= need || halls) break;
    B--;
  }
  if (!solved) { prog = programme(site, B, 3); solved = solve(site, prog, c) ?? fallback(site, prog); }

  // rooms and doors, floor by floor
  const { geo, floors } = solved;
  const r = site.outline;
  const rooms: Room[] = [];
  const doors: Door[] = [];
  const stairV = Math.max(0.3, Math.min(...floors.map((f) => f.L)) - 0.7);
  floors.forEach((sol, fi) => {
    const floor = site.floor0 + fi;
    const hallId = `r${rooms.length}`;
    rooms.push({ id: hallId, kind: 'hall', floor, rect: rectOuter(geo.o, r, geo.cx, 0, geo.c, sol.L), sleeps: [] });
    for (const p of sol.placed) {
      let via = hallId;
      if (p.lobby) {
        const b = p.lobby;
        via = `r${rooms.length}`;
        rooms.push({ id: via, kind: 'hall', floor, rect: rectOuter(geo.o, r, b.u, b.v, b.du, b.dv), sleeps: [] });
        const [x, y] = toOuter(geo.o, r, b.door[0], b.door[1]);
        doors.push({ floor, x, y, between: [via, hallId] });
      }
      const id = `r${rooms.length}`;
      rooms.push({ id, kind: p.spec.kind, floor, rect: rectOuter(geo.o, r, p.u, p.v, p.du, p.dv), sleeps: [] });
      const [x, y] = toOuter(geo.o, r, p.door[0], p.door[1]);
      doors.push({ floor, x, y, between: [id, via] });
    }
    if (fi === 0 && geo.ent) {
      const e = geo.ent, L = sol.L;
      let pu: number, pv: number;
      if (e.edge === 'bottom') { pu = (Math.max(e.a0, geo.cx) + Math.min(e.a1, geo.cx + geo.c)) / 2; pv = 0; } else {
        pu = e.edge === 'left' ? 0 : geo.A;
        pv = (Math.max(e.a0, 0) + Math.min(e.a1, L)) / 2;
      }
      const [x, y] = toOuter(geo.o, r, pu, pv);
      doors.push({ floor, x, y, between: [hallId, site.kind === 'house' ? 'outside' : 'stair'] });
    }
    if (site.kind === 'house') {
      const [x, y] = toOuter(geo.o, r, geo.cx + geo.c / 2, stairV);
      doors.push({ floor, x, y, between: [hallId, 'stair'] });
    }
  });

  // sleepers: the largest groups (then the couple) take the largest bedrooms
  const sleepRooms = rooms.filter((x) => x.kind === (halls ? 'study_bedroom' : 'bedroom'))
    .sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h || a.floor - b.floor || Number(a.id.slice(1)) - Number(b.id.slice(1)));
  if (halls) people.forEach((w, k) => { if (k < sleepRooms.length) sleepRooms[k].sleeps.push(w.i); });
  else {
    const a = assign(people, sleepRooms.length) ?? { rooms: [people], sofa: null };
    const couple = (g: Who[]): number => Number(g.some((w) => w.role === ROLE_HEAD) && g.some((w) => w.role === ROLE_PARTNER));
    const groups = a.rooms.slice().sort((x, y) => y.length - x.length || couple(y) - couple(x) || x[0].i - y[0].i);
    groups.forEach((g, k) => { if (k < sleepRooms.length) sleepRooms[k].sleeps.push(...g.map((w) => w.i).sort((x, y) => x - y)); });
    if (a.sofa) (rooms.find((x) => x.kind === 'living') ?? rooms.find((x) => x.kind === 'kitchen_living') ?? sleepRooms[0]).sleeps.push(a.sofa.i);
  }

  return { outline: { ...r }, floors: floors.map((_, fi) => site.floor0 + fi), rooms, doors, kind: site.kind, frontage: site.frontage };
}
