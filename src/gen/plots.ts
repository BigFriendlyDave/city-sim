import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { fnv1a32 } from '../core/hash';
import { dcos, dsin } from '../core/dmath';
import { SpatialGrid } from '../core/spatial';
import { convexOverlap, dist, pointInPolygon, polygonArea, projectToPolyline } from '../core/geom';
import { Line, mergeIntervals, pointQuadDist2, polyBox, polyQuadOverlap, quadBox, quadSegDist2, segDist2 } from './plotgeom';
import type { Box } from './plotgeom';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import type { RoadGraph } from './roadgraph';
import type {
  BuildingType, District, DistrictType, OpenSpace, Plot, RailNode, RoadClass, ShoppingArea, Street, Terrain,
} from '../model/types';

/** Everything buildPlots reads. `streets` must already be named (nameStreets) and `districts` named. */
export interface PlotCtx {
  size: number;
  terrain: Terrain;
  roads: RoadGraph;
  streets: Street[];
  districts: District[];
  districtAt(x: number, y: number): number;
  isWater(x: number, y: number): boolean;
  corridor(x: number, y: number): boolean;
  rail: { nodes: RailNode[] };
  centre: Vec2;
  /** Rotation of the centre street grid (placeCentre's gridAngle). */
  gridAngle: number;
}

export interface PlotResult { plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[] }

// ---------------------------------------------------------------- constants

const TAU = 6.283185307179586;
/** Footprint raster for water / rail / open-space tests (m). */
const RCELL = 5;
/** Park-growing raster (m) and ray step. */
const PCELL = 8;
const PARK_RAYS = 32;
const PARK_STEP = 6;
const PARK_MARGIN = 6;
const PARK_MIN_AREA = 20000;
const PARK_TRIES = 18;
/** A plot of a lesser street keeps this far from a junction (m), plus a hair. */
const CORNER_R = 15.5;
/** Gap kept beside a bridge (m). */
const ABUTMENT = 15;
const MAX_SLOPE = 0.22;
/** Narrowest frontage gap the infill pass tries to fill (m). */
const MIN_GAP = 5;
/** Longer gaps are blocked ground (back yards, parks), not slivers: the first pass already tried them. */
const MAX_GAP = 50;
const GRID_CELL = 24;

const CLS_RANK: Record<RoadClass, number> = { motorway: 0, main: 1, local: 2, lane: 3, footpath: 4 };

interface Spec { w: [number, number]; d: [number, number]; sb: [number, number]; gap: [number, number] }
const SPEC: Record<BuildingType, Spec> = {
  tenement: { w: [14, 18], d: [18, 22], sb: [1.5, 3], gap: [0, 0] },
  terrace: { w: [5, 6.5], d: [20, 30], sb: [3, 5], gap: [0, 0] },
  semi: { w: [8, 10], d: [24, 32], sb: [6, 9], gap: [0, 0] },
  detached: { w: [14, 20], d: [26, 36], sb: [6, 10], gap: [2, 4] },
  villa: { w: [25, 40], d: [40, 60], sb: [8, 12], gap: [3, 8] },
  flats: { w: [25, 40], d: [22, 32], sb: [5, 8], gap: [4, 10] },
  tower: { w: [35, 45], d: [30, 40], sb: [20, 20], gap: [10, 20] },
  shop: { w: [6, 9], d: [15, 25], sb: [1.5, 2.5], gap: [0, 0] },
  shop_with_flats: { w: [6, 9], d: [16, 24], sb: [1.5, 2.5], gap: [0, 0] },
  office: { w: [20, 45], d: [25, 40], sb: [3, 6], gap: [0, 4] },
  industrial: { w: [40, 80], d: [50, 80], sb: [6, 10], gap: [4, 12] },
  warehouse: { w: [60, 110], d: [40, 70], sb: [6, 10], gap: [4, 12] },
  school: { w: [40, 60], d: [40, 60], sb: [6, 10], gap: [0, 0] },
  church: { w: [16, 26], d: [30, 40], sb: [5, 8], gap: [0, 0] },
  station: { w: [26, 36], d: [16, 22], sb: [4, 6], gap: [0, 0] },
  shopping_centre: { w: [60, 60], d: [60, 60], sb: [0, 0], gap: [0, 0] },
  car_park: { w: [20, 40], d: [28, 40], sb: [3, 5], gap: [0, 6] },
  gap_site: { w: [8, 20], d: [14, 24], sb: [2, 4], gap: [0, 0] },
};
/** Scheme and estate interiors are sparse: allow deeper plots there. */
const DEEP: Partial<Record<DistrictType, number>> = { scheme: 1.5, estate: 1.5 };

type Profile = [BuildingType, number][];
const PROFILE: Record<DistrictType, Profile> = {
  centre: [['office', 58], ['shop', 20], ['car_park', 6], ['shop_with_flats', 8], ['tenement', 8]],
  tenement: [['tenement', 86], ['shop_with_flats', 4], ['flats', 3], ['terrace', 3], ['gap_site', 2], ['office', 2]],
  terrace: [['terrace', 82], ['semi', 5], ['tenement', 5], ['flats', 3], ['detached', 3], ['gap_site', 2]],
  villa: [['villa', 50], ['detached', 34], ['semi', 9], ['flats', 5], ['gap_site', 2]],
  scheme: [['flats', 34], ['tower', 8], ['terrace', 40], ['semi', 15], ['gap_site', 3]],
  estate: [['semi', 60], ['detached', 28], ['terrace', 8], ['flats', 3], ['gap_site', 1]],
  industrial: [['industrial', 55], ['warehouse', 30], ['office', 10], ['gap_site', 5]],
  docks: [['warehouse', 55], ['industrial', 30], ['office', 10], ['gap_site', 5]],
  business_park: [['office', 70], ['warehouse', 15], ['industrial', 10], ['car_park', 5]],
};
const HOUSING: ReadonlySet<DistrictType> = new Set<DistrictType>(['tenement', 'terrace', 'villa', 'scheme', 'estate']);
const HIGH_STREET: Profile = [['shop_with_flats', 60], ['shop', 30], ['office', 5], ['gap_site', 5]];
const HUB: Profile = [['shop', 55], ['shop_with_flats', 30], ['office', 15]];
const PARADE: Profile = [['shop', 70], ['office', 20], ['car_park', 10]];

/** Main-road frontage in housing districts: 25% of the district's weight moves to mixed use. */
function mainProfile(p: Profile): Profile {
  const out: Profile = p.map(([t, w]) => [t, w * 0.75] as [BuildingType, number]);
  const total = p.reduce((a, [, w]) => a + w, 0);
  out.push(['shop_with_flats', total * 0.12], ['office', total * 0.08], ['flats', total * 0.05]);
  return out;
}
const MAIN_PROFILE: Partial<Record<DistrictType, Profile>> = {};
for (const t of Object.keys(PROFILE) as DistrictType[]) if (HOUSING.has(t)) MAIN_PROFILE[t] = mainProfile(PROFILE[t]);

/** Estimated dwellings per km2 of district (calibrated on full-size seed 1 with tenement 8, flats 14, tower 70, villa 2, others 1 per plot), for the school count. */
const DENSITY: Record<DistrictType, number> = {
  centre: 1000, tenement: 6700, terrace: 3500, villa: 700, scheme: 2600, estate: 500,
  industrial: 0, docks: 0, business_park: 0,
};
const DWELLINGS_PER_SCHOOL = 2500;


// ---------------------------------------------------------------- per-street state

interface Node { s: number; x: number; y: number; out: boolean }
interface Over { a: number; b: number; profile: Profile; area: string; district: number }
interface SInfo {
  st: Street;
  order: number;
  line: Line;
  w: number;
  nodes: Node[];
  /** Merged forbidden chainage intervals (corners, dead ends, bridges). */
  forbid: [number, number][];
  over: Over[];
}


// ---------------------------------------------------------------- the generator

export function buildPlots(seed: number, ctx: PlotCtx): PlotResult {
  const { size, roads, districts, districtAt, terrain } = ctx;
  const base = deriveSeed(seed, 'plots');
  const rng = makeRng(base);
  const plots: Plot[] = [];
  const openSpaces: OpenSpace[] = [];
  const grid = new SpatialGrid<number>(size, GRID_CELL);
  const bx0: number[] = [], by0: number[] = [], bx1: number[] = [], by1: number[] = [];
  const dById = new Map<number, District>();
  for (const d of districts) dById.set(d.id, d);

  // ---- road corridor queries (exact): every live edge segment in a flat cell grid ----
  const SCELL = 32;
  const SN = Math.ceil(size / SCELL);
  const sx0: number[] = [], sy0: number[] = [], sx1: number[] = [], sy1: number[] = [], sEdge: number[] = [];
  for (const e of roads.edges) {
    if (roads.isRemoved(e.id)) continue;
    for (let i = 1; i < e.pts.length; i++) {
      sx0.push(e.pts[i - 1].x); sy0.push(e.pts[i - 1].y); sx1.push(e.pts[i].x); sy1.push(e.pts[i].y); sEdge.push(e.id);
    }
  }
  const nSeg = sEdge.length;
  const cellIdx = (v: number): number => { const i = Math.floor(v / SCELL); return i < 0 ? 0 : i >= SN ? SN - 1 : i; };
  const cellStart = new Int32Array(SN * SN + 1);
  for (let k = 0; k < nSeg; k++) {
    for (let j = cellIdx(Math.min(sy0[k], sy1[k])); j <= cellIdx(Math.max(sy0[k], sy1[k])); j++) {
      for (let i = cellIdx(Math.min(sx0[k], sx1[k])); i <= cellIdx(Math.max(sx0[k], sx1[k])); i++) cellStart[j * SN + i + 1]++;
    }
  }
  for (let c = 0; c < SN * SN; c++) cellStart[c + 1] += cellStart[c];
  const cellList = new Int32Array(cellStart[SN * SN]);
  const fillAt = cellStart.slice(0, SN * SN);
  for (let k = 0; k < nSeg; k++) {
    for (let j = cellIdx(Math.min(sy0[k], sy1[k])); j <= cellIdx(Math.max(sy0[k], sy1[k])); j++) {
      for (let i = cellIdx(Math.min(sx0[k], sx1[k])); i <= cellIdx(Math.max(sx0[k], sx1[k])); i++) cellList[fillAt[j * SN + i]++] = k;
    }
  }
  const segStamp = new Int32Array(nSeg);
  let segEpoch = 0;
  /** Calls fn for each segment whose cell range meets the box (candidates); fn returns true to stop. */
  const segsIn = (minX: number, minY: number, maxX: number, maxY: number, fn: (k: number) => boolean | void): void => {
    segEpoch++;
    const j1 = cellIdx(maxY), i1 = cellIdx(maxX);
    for (let j = cellIdx(minY); j <= j1; j++) {
      for (let i = cellIdx(minX); i <= i1; i++) {
        const c = j * SN + i;
        for (let m = cellStart[c], me = cellStart[c + 1]; m < me; m++) {
          const k = cellList[m];
          if (segStamp[k] === segEpoch) continue;
          segStamp[k] = segEpoch;
          if (fn(k) === true) return;
        }
      }
    }
  };
  const roadHit = (q: Vec2[], box: Box): boolean => {
    let hit = false;
    segsIn(box.minX - 9, box.minY - 9, box.maxX + 9, box.maxY + 9, (k) => {
      const lim = roads.edges[sEdge[k]].width / 2 + 0.3;
      const ax = sx0[k], ay = sy0[k], bx = sx1[k], by = sy1[k];
      if ((ax > bx ? ax : bx) < box.minX - lim || (ax < bx ? ax : bx) > box.maxX + lim) return false;
      if ((ay > by ? ay : by) < box.minY - lim || (ay < by ? ay : by) > box.maxY + lim) return false;
      if (quadSegDist2(q, ax, ay, bx, by) < lim * lim) { hit = true; return true; }
      return false;
    });
    return hit;
  };
  const edgesIn = (box: Box, fn: (id: number) => boolean | void): void => {
    const seen = new Set<number>();
    segsIn(box.minX, box.minY, box.maxX, box.maxY, (k) => {
      if (seen.has(sEdge[k])) return false;
      seen.add(sEdge[k]);
      return fn(sEdge[k]);
    });
  };

  // ---- footprint raster: water, rail corridor, open spaces ----
  const RN = Math.ceil(size / RCELL);
  const rast = new Uint8Array(RN * RN); // 0 unknown, 1 free, 2 blocked
  const natural = (x: number, y: number): boolean => ctx.isWater(x, y) || ctx.corridor(x, y);
  const rastAt = (x: number, y: number): boolean => {
    const i = Math.floor(x / RCELL), j = Math.floor(y / RCELL);
    if (i < 0 || j < 0 || i >= RN || j >= RN) return true;
    const k = j * RN + i;
    let v = rast[k];
    if (v === 0) {
      // water (10 m mask) and rail corridor (5 m raster) are both aligned to this grid, so the centre is exact
      v = natural((i + 0.5) * RCELL, (j + 0.5) * RCELL) ? 2 : 1;
      rast[k] = v;
    }
    return v === 2;
  };
  const CLEAN = 40;
  const CN = Math.ceil(size / CLEAN);
  const clean = new Uint8Array(CN * CN); // 0 unknown, 1 nothing blocked anywhere in the 40 m cell, 2 otherwise
  const isClean = (i: number, j: number): boolean => {
    const k = j * CN + i;
    let v = clean[k];
    if (v === 0) {
      v = 1;
      const per = CLEAN / RCELL;
      for (let b = 0; b < per && v === 1; b++) {
        for (let a = 0; a < per; a++) if (rastAt((i * per + a + 0.5) * RCELL, (j * per + b + 0.5) * RCELL)) { v = 2; break; }
      }
      clean[k] = v;
    }
    return v === 1;
  };
  // Open spaces, indexed by the 40 m cells their bounding box covers, for exact quad tests.
  const openCells = new Map<number, number[]>();
  const openPolys: Vec2[][] = [];
  const registerOpen = (poly: Vec2[], id: number): void => {
    openPolys[id] = poly;
    const bx = polyBox(poly);
    for (let j = Math.floor(bx.minY / CLEAN); j <= Math.floor(bx.maxY / CLEAN); j++) {
      for (let i = Math.floor(bx.minX / CLEAN); i <= Math.floor(bx.maxX / CLEAN); i++) {
        const k = j * CN + i;
        const l = openCells.get(k);
        if (l) l.push(id); else openCells.set(k, [id]);
      }
    }
  };
  const openHit = (q: Vec2[], box: Box): boolean => {
    if (openCells.size === 0) return false;
    for (let j = Math.floor(box.minY / CLEAN); j <= Math.floor(box.maxY / CLEAN); j++) {
      for (let i = Math.floor(box.minX / CLEAN); i <= Math.floor(box.maxX / CLEAN); i++) {
        const l = openCells.get(j * CN + i);
        if (l) for (const id of l) if (polyQuadOverlap(openPolys[id], q)) return true;
      }
    }
    return false;
  };
  /** Exact: footprint meets water or rail corridor (wet cells vs the quad) or an open space. */
  const blockedQuad = (q: Vec2[]): boolean => {
    const box = quadBox(q);
    if (openHit(q, box)) return true;
    const i1 = Math.floor(box.maxX / CLEAN), j1 = Math.floor(box.maxY / CLEAN);
    let all = i1 < CN && j1 < CN && box.minX >= 0 && box.minY >= 0;
    for (let j = Math.floor(box.minY / CLEAN); all && j <= j1; j++) {
      for (let i = Math.floor(box.minX / CLEAN); i <= i1; i++) if (!isClean(i, j)) { all = false; break; }
    }
    if (all) return false;
    const ci1 = Math.floor(box.maxX / RCELL), cj1 = Math.floor(box.maxY / RCELL);
    for (let j = Math.floor(box.minY / RCELL); j <= cj1; j++) {
      for (let i = Math.floor(box.minX / RCELL); i <= ci1; i++) {
        if (!rastAt((i + 0.5) * RCELL, (j + 0.5) * RCELL)) continue;
        const x = i * RCELL, y = j * RCELL;
        if (convexOverlap(q, [{ x, y }, { x: x + RCELL, y }, { x: x + RCELL, y: y + RCELL }, { x, y: y + RCELL }])) return true;
      }
    }
    return false;
  };
  // ---- streets: order, widths, junction data ----
  const order = ctx.streets
    .filter((s) => s.cls !== 'motorway' && s.cls !== 'footpath' && s.edgeIds.length > 0 && s.line.length >= 2 && s.length > 4)
    .sort((a, b) => CLS_RANK[a.cls] - CLS_RANK[b.cls] || b.length - a.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const infos: SInfo[] = order.map((st, i) => ({
    st, order: i, line: new Line(st.line), w: roads.edges[st.edgeIds[0]].width, nodes: [], forbid: [], over: [],
  }));
  const infoById = new Map<string, SInfo>();
  for (const si of infos) infoById.set(si.st.id, si);

  for (const si of infos) {
    const { st, line } = si;
    const L = line.length;
    const iv: [number, number][] = [];
    // chainage of every edge boundary along the street
    let acc = 0;
    const bounds: { s: number; edge: number }[] = [{ s: 0, edge: st.edgeIds[0] }];
    for (const eid of st.edgeIds) {
      const e = roads.edges[eid];
      let l = 0;
      for (let i = 1; i < e.pts.length; i++) l += dist(e.pts[i - 1], e.pts[i]);
      if (e.bridge) iv.push([acc - ABUTMENT, acc + l + ABUTMENT]);
      acc += l;
      bounds.push({ s: Math.min(acc, L), edge: eid });
    }
    for (const bd of bounds) {
      const p = line.at(bd.s);
      const e = roads.edges[bd.edge];
      const na = roads.nodes[e.a], nb = roads.nodes[e.b];
      const nid = dist(na, p) <= dist(nb, p) ? e.a : e.b;
      const nd = roads.nodes[nid];
      let clr = 2;
      let out = false;
      const seen = new Set<string>();
      for (const eid of roads.edgesAt(nid)) {
        if (roads.isRemoved(eid)) continue;
        const o = roads.edges[eid];
        if (o.streetId === st.id || (o.streetId !== undefined && seen.has(o.streetId))) continue;
        if (o.streetId !== undefined) {
          seen.add(o.streetId);
          const ot = infoById.get(o.streetId);
          if (ot && ot.order < si.order) out = true;
        }
        clr = Math.max(clr, o.width / 2 + 4);
      }
      si.nodes.push({ s: bd.s, x: nd.x, y: nd.y, out });
      iv.push([bd.s - clr, bd.s + clr]);
    }
    si.forbid = mergeIntervals(iv);
  }

  // ---- plot construction / validity ----
  const streetOf = (si: SInfo): string => si.st.name;
  const fr = [0, 0, 0, 0];
  const makeQuad = (si: SInfo, sm: number, sd: 1 | -1, w: number, d: number, sb: number): Vec2[] => {
    si.line.frame(sm, fr);
    const tx = fr[2], ty = fr[3];
    const nx = sd === 1 ? ty : -ty, ny = sd === 1 ? -tx : tx;
    // keep the frontage midpoint within plot width/2 + 12 m of the street, even beside a main road
    const off = si.w / 2 + Math.max(1.5, Math.min(sb, w / 2 + 11.5 - si.w / 2));
    const cx = fr[0] + nx * off, cy = fr[1] + ny * off;
    const hx = tx * w / 2, hy = ty * w / 2;
    return [
      { x: cx - hx, y: cy - hy }, { x: cx + hx, y: cy + hy },
      { x: cx + hx + nx * d, y: cy + hy + ny * d }, { x: cx - hx + nx * d, y: cy - hy + ny * d },
    ];
  };
  const inBounds = (q: Vec2[]): boolean => {
    for (const p of q) if (!(p.x >= 0 && p.y >= 0 && p.x < size && p.y < size)) return false;
    return true;
  };
  const cornerOk = (si: SInfo, q: Vec2[]): boolean => {
    const cx = (q[0].x + q[2].x) / 2, cy = (q[0].y + q[2].y) / 2;
    for (const nd of si.nodes) {
      // spatial, not by chainage: a crescent can curl back past its own far end
      if (!nd.out || Math.abs(nd.x - cx) > 120 || Math.abs(nd.y - cy) > 120) continue;
      if (pointQuadDist2(nd, q) < CORNER_R * CORNER_R) return false;
    }
    return true;
  };
  const overlapsPlot = (q: Vec2[], box: Box): boolean => {
    for (const k of grid.query(box)) {
      if (bx1[k] <= box.minX || bx0[k] >= box.maxX || by1[k] <= box.minY || by0[k] >= box.maxY) continue;
      if (convexOverlap(q, plots[k].footprint)) return true;
    }
    return false;
  };
  const fits = (si: SInfo, q: Vec2[]): Box | null => {
    if (!inBounds(q)) return null;
    if (!cornerOk(si, q)) return null;
    const box = quadBox(q);
    if (roadHit(q, box)) return null;
    if (overlapsPlot(q, box)) return null;
    if (blockedQuad(q)) return null;
    const cx = (q[0].x + q[2].x) / 2, cy = (q[0].y + q[2].y) / 2;
    if (slopeAt(terrain, cx, cy) > MAX_SLOPE) return null;
    return box;
  };
  const stemHash = new Map<string, number>();
  const commit = (si: SInfo, q: Vec2[], box: Box, type: BuildingType, sd: 1 | -1, s0: number, s1: number, did: number, name?: string): Plot => {
    let h = stemHash.get(si.st.id);
    if (h === undefined) { h = fnv1a32(si.st.id, base); stemHash.set(si.st.id, h); }
    const plot: Plot = {
      id: `tmp${plots.length}`, streetId: si.st.id, side: sd, s0: Math.max(0, s0), s1: Math.min(si.line.length, s1), footprint: q, districtId: did, type,
      address: name ? { street: streetOf(si), name } : { street: streetOf(si) },
      dwellings: 0, businessUnits: 0, seed: fnv1a32(`${Math.round(s0 * 10)}|${sd}`, h),
    };
    grid.insert(plots.length, box);
    bx0.push(box.minX); by0.push(box.minY); bx1.push(box.maxX); by1.push(box.maxY);
    plots.push(plot);
    return plot;
  };
  const dims = (type: BuildingType, did: number, r: Rng): { w: number; d: number; sb: number } => {
    const sp = SPEC[type];
    const dt = dById.get(did)?.type;
    const deep = (dt && DEEP[dt]) || 1;
    return { w: r.range(sp.w[0], sp.w[1]), d: r.range(sp.d[0], sp.d[1]) * (type === 'terrace' || type === 'semi' || type === 'detached' ? deep : 1), sb: r.range(sp.sb[0], sp.sb[1]) };
  };

  // ================================================================ 1. open spaces
  // Free-ground test for park growth: not water/rail/road(local+) within width/2 + margin.
  const PN = Math.ceil(size / PCELL);
  const pfree = new Uint8Array(PN * PN);
  const parkFree = (x: number, y: number): boolean => {
    if (!(x >= 0 && y >= 0 && x < size && y < size)) return false;
    const i = Math.floor(x / PCELL), j = Math.floor(y / PCELL);
    const k = j * PN + i;
    let v = pfree[k];
    if (v === 0) {
      const cx = (i + 0.5) * PCELL, cy = (j + 0.5) * PCELL;
      let ok = !natural(cx, cy);
      if (ok) {
        segsIn(cx - 25, cy - 25, cx + 25, cy + 25, (k) => {
          const e = roads.edges[sEdge[k]];
          if (e.cls === 'lane' || e.cls === 'footpath') return false;
          const lim = e.width / 2 + PARK_MARGIN + PCELL * 0.71;
          if (segDist2(cx, cy, sx0[k], sy0[k], sx1[k], sy1[k]) < lim * lim) { ok = false; return true; }
          return false;
        });
      }
      v = ok ? 1 : 2;
      pfree[k] = v;
    }
    return v === 1;
  };
  const openMask = new Uint8Array(PN * PN);
  const stampOpen = (poly: Vec2[]): void => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of poly) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    for (let j = Math.max(0, Math.floor(minY / PCELL) - 1); j <= Math.min(PN - 1, Math.floor(maxY / PCELL) + 1); j++) {
      for (let i = Math.max(0, Math.floor(minX / PCELL) - 1); i <= Math.min(PN - 1, Math.floor(maxX / PCELL) + 1); i++) {
        if (pointInPolygon({ x: (i + 0.5) * PCELL, y: (j + 0.5) * PCELL }, poly)) openMask[j * PN + i] = 1;
      }
    }
  };
  const free = (x: number, y: number): boolean =>
    parkFree(x, y) && openMask[Math.floor(y / PCELL) * PN + Math.floor(x / PCELL)] === 0;

  /** Star-shaped blob grown from (x, y) inside district `did`; null when under the minimum area. */
  const growBlob = (x: number, y: number, did: number, rMax: number, rot: number): Vec2[] | null => {
    if (!free(x, y)) return null;
    const rad: number[] = [];
    for (let k = 0; k < PARK_RAYS; k++) {
      const a = rot + (k * TAU) / PARK_RAYS;
      const dx = dcos(a), dy = dsin(a);
      let r = 0;
      while (r + PARK_STEP <= rMax) {
        const nx = x + dx * (r + PARK_STEP), ny = y + dy * (r + PARK_STEP);
        if (!free(nx, ny) || districtAt(nx, ny) !== did) break;
        r += PARK_STEP;
      }
      rad.push(r);
    }
    for (let pass = 0; pass < 8; pass++) {
      const poly: Vec2[] = rad.map((r, k) => {
        const a = rot + (k * TAU) / PARK_RAYS;
        return { x: x + dcos(a) * r, y: y + dsin(a) * r };
      });
      // chords between rays must stay on free ground too
      let ok = true;
      for (let k = 0; k < PARK_RAYS && ok; k++) {
        const p = poly[k], q = poly[(k + 1) % PARK_RAYS];
        const n = Math.max(1, Math.ceil(dist(p, q) / 5));
        for (let m = 1; m < n; m++) {
          const f = m / n;
          if (!free(p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f)) { ok = false; break; }
        }
      }
      if (ok) return Math.abs(polygonArea(poly)) >= PARK_MIN_AREA ? poly : null;
      for (let k = 0; k < PARK_RAYS; k++) rad[k] *= 0.9;
    }
    return null;
  };

  const slopeCells = (d: District): number[] => {
    const W = Math.ceil(size / 50);
    const out: number[] = [];
    for (const c of d.cells) {
      const cx = ((c % W) + 0.5) * 50, cy = (Math.floor(c / W) + 0.5) * 50;
      if (slopeAt(terrain, cx, cy) > 0.1) out.push(c);
    }
    return out;
  };
  const cellPoint = (c: number, r: Rng): Vec2 => {
    const W = Math.ceil(size / 50);
    return { x: ((c % W) + r.next()) * 50, y: (Math.floor(c / W) + r.next()) * 50 };
  };
  const addSpace = (poly: Vec2[], kind: OpenSpace['kind'], d: District, n: number): void => {
    stampOpen(poly);
    registerOpen(poly, openSpaces.length);
    const id = `${kind === 'park' ? 'park' : 'field'}-${openSpaces.length}`;
    openSpaces.push({ id, kind, polygon: poly, name: `${d.name} ${kind === 'park' ? (n > 0 ? `Park ${n + 1}` : 'Park') : 'Playing Fields'}` });
  };
  const tryBlob = (d: District, cells: number[], rMax: number, tries: number, r: Rng): Vec2[] | null => {
    let best: Vec2[] | null = null, bestA = 0;
    for (let k = 0; k < tries; k++) {
      const c = cells[r.int(0, cells.length - 1)];
      const p = cellPoint(c, r);
      if (districtAt(p.x, p.y) !== d.id) continue;
      const poly = growBlob(p.x, p.y, d.id, rMax, r.range(0, TAU));
      if (!poly) continue;
      const a = Math.abs(polygonArea(poly));
      if (a > bestA) { bestA = a; best = poly; }
    }
    return best;
  };
  for (const d of districts) {
    const r = makeRng(deriveSeed(base, `park${d.id}`));
    const steep = slopeCells(d);
    let nPark = 0;
    if (HOUSING.has(d.type) && d.lean === 'housing') {
      const poly = tryBlob(d, d.cells, 260, PARK_TRIES, r);
      if (poly) { addSpace(poly, 'park', d, nPark++); }
    }
    if (steep.length > 20 && nPark === 0 && d.type !== 'centre') {
      const poly = tryBlob(d, steep, 200, 14, r);
      if (poly) { addSpace(poly, 'park', d, nPark++); }
    }
    if (d.type === 'scheme' || d.type === 'estate') {
      // sparse interiors: playing fields (up to 1 per 1.5 km2)
      const n = Math.floor(d.area / 1.5e6 + 0.5);
      for (let k = 0; k < n; k++) {
        const poly = tryBlob(d, d.cells, 170, 10, r);
        if (poly) addSpace(poly, 'playing_field', d, k);
      }
    }
  }

  // ================================================================ 2. shopping hub
  const hubName = ((): string => {
    const c = districts.find((d) => d.type === 'centre');
    return `${c ? c.name : 'Central'} Centre`;
  })();
  const centreD = districts.find((d) => d.type === 'centre');
  const shopping: ShoppingArea[] = [];
  const areaPlots = new Map<string, number>();
  const areaMeta = new Map<string, { kind: ShoppingArea['kind']; district: number; streets: string[]; name: string }>();

  const nearestStreetOfPoint = (p: Vec2): string | undefined => {
    let best = Infinity, bid: string | undefined;
    edgesIn({ minX: p.x - 20, minY: p.y - 20, maxX: p.x + 20, maxY: p.y + 20 }, (id) => {
      const e = roads.edges[id];
      if (e.streetId === undefined) return false;
      for (let i = 1; i < e.pts.length; i++) {
        const d2 = segDist2(p.x, p.y, e.pts[i - 1].x, e.pts[i - 1].y, e.pts[i].x, e.pts[i].y);
        if (d2 < best) { best = d2; bid = e.streetId; }
      }
      return false;
    });
    return bid;
  };

  if (centreD) {
    const ca = dcos(ctx.gridAngle), sa = dsin(ctx.gridAngle);
    const U = { x: ca, y: sa }, V = { x: -sa, y: ca };
    const us: number[] = [], vs: number[] = [];
    for (const e of roads.edges) {
      if (roads.isRemoved(e.id) || e.cls !== 'local') continue;
      const a = e.pts[0], b = e.pts[e.pts.length - 1];
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (districtAt(mx, my) !== centreD.id) continue;
      const dx = b.x - a.x, dy = b.y - a.y, l = Math.sqrt(dx * dx + dy * dy);
      if (l < 20) continue;
      const cu = (dx * U.x + dy * U.y) / l, cv = (dx * V.x + dy * V.y) / l;
      const ou = (mx - ctx.centre.x) * U.x + (my - ctx.centre.y) * U.y;
      const ov = (mx - ctx.centre.x) * V.x + (my - ctx.centre.y) * V.y;
      if (Math.abs(cu) > 0.998 && Math.abs(ov) < 700) vs.push(ov);
      else if (Math.abs(cv) > 0.998 && Math.abs(ou) < 700) us.push(ou);
    }
    const cluster = (a: number[]): number[] => {
      a.sort((p, q) => p - q);
      const out: { sum: number; n: number }[] = [];
      for (const v of a) {
        const last = out[out.length - 1];
        if (last && v - last.sum / last.n < 8) { last.sum += v; last.n++; } else out.push({ sum: v, n: 1 });
      }
      return out.map((o) => o.sum / o.n);
    };
    const cu = cluster(us), cv = cluster(vs);
    const INS = 11.2;
    type Cand = { i: number; j: number; d: number };
    const cands: Cand[] = [];
    for (let i = 0; i + 1 < cu.length; i++) {
      for (let j = 0; j + 1 < cv.length; j++) {
        const du = cu[i + 1] - cu[i], dv = cv[j + 1] - cv[j];
        if (du < 80 || du > 170 || dv < 80 || dv > 170) continue;
        const mu = (cu[i] + cu[i + 1]) / 2, mv = (cv[j] + cv[j + 1]) / 2;
        cands.push({ i, j, d: mu * mu + mv * mv });
      }
    }
    cands.sort((p, q) => p.d - q.d || p.i - q.i || p.j - q.j);
    const W2 = (u: number, v: number): Vec2 => ({ x: ctx.centre.x + U.x * u + V.x * v, y: ctx.centre.y + U.y * u + V.y * v });
    for (const c of cands) {
      const u0 = cu[c.i] + INS, u1 = cu[c.i + 1] - INS, v0 = cv[c.j] + INS, v1 = cv[c.j + 1] - INS;
      // front along the long side: pick the pair of lines whose spacing is larger
      const q = [W2(u0, v0), W2(u1, v0), W2(u1, v1), W2(u0, v1)];
      const mid = W2((u0 + u1) / 2, (v0 + v1) / 2);
      if (districtAt(mid.x, mid.y) !== centreD.id || !inBounds(q) || blockedQuad(q)) continue;
      const box = quadBox(q);
      if (roadHit(q, box)) continue;
      // sides: u-direction sides sit on v-lines (constant v); v-direction sides on u-lines
      const sides: { line: number; axis: 'u' | 'v'; len: number; a: Vec2; b: Vec2 }[] = [
        { line: cv[c.j], axis: 'v', len: u1 - u0, a: q[0], b: q[1] },
        { line: cv[c.j + 1], axis: 'v', len: u1 - u0, a: q[3], b: q[2] },
        { line: cu[c.i], axis: 'u', len: v1 - v0, a: q[0], b: q[3] },
        { line: cu[c.i + 1], axis: 'u', len: v1 - v0, a: q[1], b: q[2] },
      ];
      const ids: string[] = [];
      let primary: { id: string; a: Vec2; b: Vec2; len: number } | null = null;
      for (const sd of sides) {
        const m = { x: (sd.a.x + sd.b.x) / 2, y: (sd.a.y + sd.b.y) / 2 };
        // step from the inset side out to the road centreline, away from the block middle
        const ax = sd.axis === 'v' ? V : U;
        const sgn = (m.x - mid.x) * ax.x + (m.y - mid.y) * ax.y < 0 ? -1 : 1;
        const sid = nearestStreetOfPoint({ x: m.x + ax.x * INS * sgn, y: m.y + ax.y * INS * sgn });
        if (!sid) continue;
        if (!ids.includes(sid)) ids.push(sid);
        if (!primary || sd.len > primary.len) primary = { id: sid, a: sd.a, b: sd.b, len: sd.len };
      }
      if (ids.length < 4 || !primary) continue;
      // two extra parallel lines, nearest first
      const extra: { off: number; pt: Vec2 }[] = [
        { off: Math.abs(cu[c.i - 1] ?? 1e9), pt: W2(cu[c.i - 1] ?? 1e9, (v0 + v1) / 2) },
        { off: Math.abs(cu[c.i + 2] ?? 1e9), pt: W2(cu[c.i + 2] ?? 1e9, (v0 + v1) / 2) },
        { off: Math.abs(cv[c.j - 1] ?? 1e9), pt: W2((u0 + u1) / 2, cv[c.j - 1] ?? 1e9) },
        { off: Math.abs(cv[c.j + 2] ?? 1e9), pt: W2((u0 + u1) / 2, cv[c.j + 2] ?? 1e9) },
      ].filter((e) => e.off < 1e8).sort((p, q) => p.off - q.off);
      for (const e of extra) {
        if (ids.length >= 6) break;
        const sid = nearestStreetOfPoint(e.pt);
        if (sid && !ids.includes(sid)) ids.push(sid);
      }
      const si = infoById.get(primary.id);
      if (!si) continue;
      // frontage = the bay between the two cross-street centrelines (the inset quad plus INS at each end)
      const pl = dist(primary.a, primary.b) || 1;
      const ex = ((primary.b.x - primary.a.x) / pl) * INS, ey = ((primary.b.y - primary.a.y) / pl) * INS;
      const ca0 = projectToPolyline(si.st.line, { x: primary.a.x - ex, y: primary.a.y - ey });
      const cb0 = projectToPolyline(si.st.line, { x: primary.b.x + ex, y: primary.b.y + ey });
      const cen = { x: (q[0].x + q[2].x) / 2, y: (q[0].y + q[2].y) / 2 };
      const side = projectToPolyline(si.st.line, cen).side;
      commit(si, q, box, 'shopping_centre', side, Math.min(ca0.s, cb0.s), Math.max(ca0.s, cb0.s), centreD.id, hubName);
      areaMeta.set('hub', { kind: 'hub', district: centreD.id, streets: ids.slice(0, 6), name: hubName });
      areaPlots.set('hub', 1);
      for (const sid of ids.slice(0, 6)) {
        const s2 = infoById.get(sid);
        if (s2) s2.over.push({ a: 0, b: s2.line.length, profile: HUB, area: 'hub', district: centreD.id });
      }
      break;
    }
  }

  // ================================================================ 3. stations
  for (const n of ctx.rail.nodes) {
    if (!n.station) continue;
    const near = new Set<string>();
    edgesIn({ minX: n.x - 90, minY: n.y - 90, maxX: n.x + 90, maxY: n.y + 90 }, (id) => {
      const e = roads.edges[id];
      if (e.streetId !== undefined && !e.bridge) near.add(e.streetId);
      return false;
    });
    let best: { si: SInfo; q: Vec2[]; box: Box; sd: 1 | -1; s0: number; s1: number; d: number } | null = null;
    for (const sid of [...near].sort()) {
      const si = infoById.get(sid);
      if (!si) continue;
      const pr = projectToPolyline(si.st.line, n);
      if (pr.dist > 75) continue;
      for (let off = -48; off <= 48; off += 6) {
        for (const sd of [1, -1] as const) {
          const sm = pr.s + off;
          if (sm < 4 || sm > si.line.length - 4) continue;
          const sp = SPEC.station;
          const w = (sp.w[0] + sp.w[1]) / 2, dd = (sp.d[0] + sp.d[1]) / 2;
          const q = makeQuad(si, sm, sd, w, dd, sp.sb[0]);
          const c = { x: (q[0].x + q[2].x) / 2, y: (q[0].y + q[2].y) / 2 };
          const dn = dist(c, n);
          if (dn > 72 || (best && dn >= best.d)) continue;
          const box = fits(si, q);
          if (box) best = { si, q, box, sd, s0: sm - w / 2, s1: sm + w / 2, d: dn };
        }
      }
    }
    if (best) {
      const c = { x: (best.q[0].x + best.q[2].x) / 2, y: (best.q[0].y + best.q[2].y) / 2 };
      commit(best.si, best.q, best.box, 'station', best.sd, best.s0, best.s1, districtAt(c.x, c.y), n.station.name);
      continue;
    }
    // No street frontage within reach (stations usually sit off the road net): a free-standing
    // building beside the formation, attached to the nearest street for its address.
    let nearest: { si: SInfo; s: number; side: 1 | -1; d: number } | null = null;
    for (const si of infos) {
      const pr = projectToPolyline(si.st.line, n);
      if (!nearest || pr.dist < nearest.d) nearest = { si, s: pr.s, side: pr.side, d: pr.dist };
    }
    if (!nearest) continue;
    const sp = SPEC.station;
    const w = (sp.w[0] + sp.w[1]) / 2, dd = (sp.d[0] + sp.d[1]) / 2;
    let done = false;
    for (let r = 24; r <= 70 && !done; r += 6) {
      for (let k = 0; k < 12 && !done; k++) {
        const a = (k * TAU) / 12;
        const cx = n.x + dcos(a) * r, cy = n.y + dsin(a) * r;
        const q = [{ x: cx - w / 2, y: cy - dd / 2 }, { x: cx + w / 2, y: cy - dd / 2 }, { x: cx + w / 2, y: cy + dd / 2 }, { x: cx - w / 2, y: cy + dd / 2 }];
        if (!inBounds(q) || districtAt(cx, cy) < 0) continue;
        const box = quadBox(q);
        if (roadHit(q, box) || overlapsPlot(q, box) || blockedQuad(q)) continue;
        commit(nearest.si, q, box, 'station', nearest.side, Math.max(0, nearest.s - w / 2), nearest.s + w / 2, districtAt(cx, cy), n.station.name);
        done = true;
      }
    }
  }

  // ================================================================ 4. schools and churches
  const byDistrict = new Map<number, SInfo[]>();
  for (const si of infos) {
    if (si.st.cls !== 'local' || si.line.length < 90) continue;
    const mid = si.line.at(si.line.length / 2);
    const did = districtAt(mid.x, mid.y);
    const l = byDistrict.get(did);
    if (l) l.push(si); else byDistrict.set(did, [si]);
  }
  const placeSpecial = (d: District, type: 'school' | 'church', name: string, r: Rng): boolean => {
    const list = byDistrict.get(d.id);
    if (!list || list.length === 0) return false;
    for (let k = 0; k < 80; k++) {
      const si = list[r.int(0, list.length - 1)];
      const L = si.line.length;
      const sm = r.range(30, L - 30);
      const sd: 1 | -1 = r.chance(0.5) ? 1 : -1;
      const p = si.line.at(sm);
      if (districtAt(p.x, p.y) !== d.id) continue;
      const sp = SPEC[type];
      const w = r.range(sp.w[0], sp.w[1]), dd = r.range(sp.d[0], sp.d[1]);
      if (sm - w / 2 < 0 || sm + w / 2 > L) continue;
      let blocked = false;
      for (const f of si.forbid) if (f[0] < sm + w / 2 && f[1] > sm - w / 2) { blocked = true; break; }
      if (blocked) continue;
      const q = makeQuad(si, sm, sd, w, dd, r.range(sp.sb[0], sp.sb[1]));
      const box = fits(si, q);
      if (!box) continue;
      commit(si, q, box, type, sd, sm - w / 2, sm + w / 2, d.id, name);
      return true;
    }
    return false;
  };
  for (const d of districts) {
    if (d.type === 'industrial' || d.type === 'docks' || d.type === 'business_park') continue;
    const r = makeRng(deriveSeed(base, `civic${d.id}`));
    const est = (d.area / 1e6) * DENSITY[d.type];
    const nSchools = Math.floor(est / DWELLINGS_PER_SCHOOL + r.next());
    for (let k = 0; k < nSchools; k++) placeSpecial(d, 'school', `${d.name} ${k === 0 ? '' : `${k + 1} `}Primary School`.replace('  ', ' '), r);
    placeSpecial(d, 'church', `${d.name} Parish Church`, r);
  }

  // ================================================================ 5. high streets
  {
    const W = Math.ceil(size / 50);
    interface Run { si: SInfo; a: number; b: number }
    const runs = new Map<number, Run[]>();
    for (const si of infos) {
      const L = si.line.length;
      let cur = -2, start = 0;
      const flush = (end: number): void => {
        if (cur >= 0 && end - start >= 120) {
          const l = runs.get(cur);
          const r: Run = { si, a: start, b: end };
          if (l) l.push(r); else runs.set(cur, [r]);
        }
      };
      for (let s = 0; s <= L; s += 10) {
        const p = si.line.at(s);
        const did = districtAt(p.x, p.y);
        if (did !== cur) { flush(s - 10 < start ? start : s - 10); cur = did; start = s; }
      }
      flush(L);
    }
    for (const d of districts) {
      if (d.type === 'centre') continue;
      const list = runs.get(d.id);
      if (!list) continue;
      let cx = 0, cy = 0;
      for (const c of d.cells) { cx += ((c % W) + 0.5) * 50; cy += (Math.floor(c / W) + 0.5) * 50; }
      const cen = { x: cx / d.cells.length, y: cy / d.cells.length };
      const business = !HOUSING.has(d.type);
      const score = (r: Run): number => {
        const m = r.si.line.at((r.a + r.b) / 2);
        const main = r.si.st.cls === 'main' ? 1 : 0;
        return dist(m, cen) - (main && !business ? 2000 : 0) - Math.min(r.b - r.a, 600) * 0.5;
      };
      const sorted = list.filter((r) => r.si.st.cls === 'main' || r.si.st.cls === 'local')
        .sort((p, q) => score(p) - score(q) || (p.si.st.id < q.si.st.id ? -1 : 1));
      const r0 = sorted[0];
      if (!r0) continue;
      const rr = makeRng(deriveSeed(base, `hs${d.id}`));
      const want = business ? rr.range(120, 250) : rr.range(400, 900);
      const len = Math.min(want, r0.b - r0.a);
      const pr = projectToPolyline(r0.si.st.line, cen);
      const mid = Math.min(Math.max(pr.s, r0.a + len / 2), r0.b - len / 2);
      const a = mid - len / 2, b = mid + len / 2;
      const isHigh = r0.si.st.cls === 'main' && len >= 400 && !business;
      const key = `hs${d.id}`;
      r0.si.over.push({ a, b, profile: business ? PARADE : HIGH_STREET, area: key, district: d.id });
      areaMeta.set(key, { kind: isHigh ? 'high_street' : 'parade', district: d.id, streets: [r0.si.st.id], name: isHigh ? `${d.name} High Street` : `${d.name} Parade` });
    }
  }

  // ================================================================ 6. frontage walk
  const profileFor = (dt: DistrictType, main: boolean): Profile => (main && MAIN_PROFILE[dt]) || PROFILE[dt];
  const placed: [number, number][][] = infos.map(() => []).concat(infos.map(() => []));
  for (const si of infos) {
    const L = si.line.length;
    const isMain = si.st.cls === 'main';
    for (const sd of [1, -1] as const) {
      const runs = placed[si.order * 2 + (sd === 1 ? 0 : 1)];
      let s = 0;
      let fi = 0;
      let pair = 0;
      let guard = 0;
      while (s < L - 3 && guard++ < 200000) {
        const sp = si.line.at(s);
        const did = districtAt(sp.x, sp.y);
        if (did < 0) { s += 4; continue; }
        const d = dById.get(did)!;
        let profile = profileFor(d.type, isMain);
        let area = '';
        for (const o of si.over) {
          if (s >= o.a && s <= o.b && (o.area !== 'hub' || did === o.district)) {
            if (o.area === 'hub' || did === o.district) { profile = o.profile; area = o.area; break; }
          }
        }
        let type: BuildingType = pair > 0 ? 'semi' : rng.weighted(profile);
        if (type === 'tower' && s < 60) type = 'flats';
        const dm = dims(type, did, rng);
        while (fi < si.forbid.length && si.forbid[fi][1] <= s) fi++;
        if (fi < si.forbid.length && si.forbid[fi][0] < s + dm.w) { s = Math.max(s + 0.5, si.forbid[fi][1]); continue; }
        if (s + dm.w > L) break;
        const sm = s + dm.w / 2;
        const q = makeQuad(si, sm, sd, dm.w, dm.d, dm.sb);
        const box = fits(si, q);
        if (!box) { s += 2; pair = 0; continue; }
        commit(si, q, box, type, sd, s, s + dm.w, did);
        runs.push([s, s + dm.w]);
        if (area) areaPlots.set(area, (areaPlots.get(area) ?? 0) + 1);
        const g = SPEC[type].gap;
        if (type === 'semi') {
          if (pair > 0) { pair = 0; s += dm.w + rng.range(2, 4); } else { pair = 1; s += dm.w; }
        } else {
          s += dm.w + (g[1] > 0 ? rng.range(g[0], g[1]) : 0);
        }
      }
    }
  }

  // ---- infill: narrow plots in the frontage gaps the first pass left (at least MIN_GAP wide) ----
  const narrow = new Map<string, Profile>();
  const narrowProfile = (dt: DistrictType, main: boolean): Profile => {
    const key = `${dt}|${main}`;
    let p = narrow.get(key);
    if (!p) { p = HOUSING.has(dt) || dt === 'centre' ? profileFor(dt, main).filter(([t]) => SPEC[t].w[0] <= 20 && t !== 'gap_site') : []; narrow.set(key, p); }
    return p;
  };
  for (const si of infos) {
    const L = si.line.length;
    const isMain = si.st.cls === 'main';
    for (const sd of [1, -1] as const) {
      const occupied = mergeIntervals(placed[si.order * 2 + (sd === 1 ? 0 : 1)].map((r) => [r[0], r[1]] as [number, number]).concat(si.forbid.map((f) => [f[0], f[1]] as [number, number])));
      let prev = 0;
      const gaps: [number, number][] = [];
      for (const o of occupied) { if (o[0] - prev >= MIN_GAP && o[0] - prev <= MAX_GAP) gaps.push([prev, o[0]]); prev = Math.max(prev, o[1]); }
      if (L - prev >= MIN_GAP && L - prev <= MAX_GAP) gaps.push([prev, L]);
      for (const [g0, g1] of gaps) {
        let s = g0;
        while (g1 - s >= MIN_GAP) {
          const sp = si.line.at(s);
          const did = districtAt(sp.x, sp.y);
          const d = did >= 0 ? dById.get(did) : undefined;
          if (!d || si.over.some((o) => s >= o.a && s <= o.b)) { s += 2; continue; }
          const np = narrowProfile(d.type, isMain);
          if (np.length === 0) { s += 2; continue; }
          const type = rng.weighted(np);
          const dm = dims(type, did, rng);
          const w = Math.min(dm.w, g1 - s);
          if (w < SPEC[type].w[0] * 0.98) { s += 2; continue; }
          const q = makeQuad(si, s + w / 2, sd, w, dm.d, dm.sb);
          const box = fits(si, q);
          if (!box) { s += 2; continue; }
          commit(si, q, box, type, sd, s, s + w, did);
          s += w;
        }
      }
    }
  }

  // ================================================================ 7. shopping areas
  const keys = [...areaMeta.keys()].sort((a, b) => (a === 'hub' ? -1 : b === 'hub' ? 1 : a < b ? -1 : 1));
  for (const key of keys) {
    const m = areaMeta.get(key)!;
    if (m.kind !== 'hub' && (areaPlots.get(key) ?? 0) < 3) continue;
    shopping.push({ id: key === 'hub' ? 'hub' : `${m.kind}-${m.district}`, kind: m.kind, districtId: m.district, streetIds: m.streets, name: m.name });
  }
  return { plots, openSpaces, shopping };
}
