import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { fnv1a32 } from '../core/hash';
import { SpatialGrid } from '../core/spatial';
import { convexOverlap, dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import { Line, mergeIntervals, pointQuadDist2, polyBox, polyQuadOverlap, quadBox, quadCentre, quadSegDist2 } from './plotgeom';
import type { Box } from './plotgeom';
import {
  ABUTMENT, CLS_RANK, CORNER_R, DEEP, GRID_CELL, MAX_SLOPE, RCELL, RIVER_CLEAR, RIVER_PARK_BODY, SPEC,
} from './plotspec';
import type { PlotCtx, SInfo } from './plotspec';
import type { BuildingType, District, OpenSpace, Plot, ShoppingArea } from '../model/types';

/** Types whose frontage chainage is reserved on their side of the street, so the frontage walk leaves it alone. */
const RESERVES: ReadonlySet<BuildingType> = new Set<BuildingType>([
  'school', 'church', 'shopping_centre', 'university', 'halls', 'hospital', 'council', 'police', 'fire_station', 'bus_depot', 'rail_depot',
]);

/** Widest road half-width (motorway 12 m) plus the 0.3 m roadHit tolerance and slack: road segment query margin (m). */
const ROAD_HALF_MAX = 13;
const CLEAN = 40;

/**
 * Shared state of one buildPlots run: the committed plots with their collision indices, the road
 * segment index, the water / rail / open-space footprint tests, and the per-street data
 * (importance order, junctions, forbidden chainage). The section builders (plotopen, plotsites,
 * plotstreets) work on it.
 *
 * The road segment grid is kept (rather than RoadGraph.edgeIndex) because SpatialGrid.query sorts
 * and allocates per call: measured on full-size seed 1, the flat grid took the whole plot stage
 * from about 4.9 s to 3.7 s. Line does binary-search chainage lookups where geom.pointAtChainage
 * is linear in the vertex count (main roads have hundreds of vertices).
 */
export class PlotWorld {
  readonly base: number;
  readonly rng: Rng;
  readonly plots: Plot[] = [];
  readonly openSpaces: OpenSpace[] = [];
  readonly dById = new Map<number, District>();
  readonly infos: SInfo[];
  readonly infoById = new Map<string, SInfo>();
  /** Shopping areas planned so far (key -> description) and shop plots placed in each. */
  readonly areaMeta = new Map<string, { kind: ShoppingArea['kind']; district: number; streets: string[]; name: string }>();
  readonly areaPlots = new Map<string, number>();
  /** Chainage intervals taken by schools, churches, the hub and campus buildings, per street side (street order * 2 + (side 1 ? 0 : 1)). */
  readonly reserved: [number, number][][] = [];
  /** Index of the plot the last failed `fits` collided with, or -1 (it failed on something else). */
  lastHit = -1;

  private readonly grid: SpatialGrid<number>;
  private readonly bx0: number[] = [];
  private readonly by0: number[] = [];
  private readonly bx1: number[] = [];
  private readonly by1: number[] = [];
  // road segments in a flat cell grid
  private readonly SCELL = 32;
  private readonly SN: number;
  readonly sx0: number[] = [];
  readonly sy0: number[] = [];
  readonly sx1: number[] = [];
  readonly sy1: number[] = [];
  readonly sEdge: number[] = [];
  private cellStart!: Int32Array;
  private cellList!: Int32Array;
  private segStamp!: Int32Array;
  private segEpoch = 0;
  // footprint raster
  private readonly RN: number;
  private readonly rast: Uint8Array;
  private readonly CN: number;
  private readonly clean: Uint8Array;
  private readonly openCells = new Map<number, number[]>();
  private readonly openPolys: Vec2[][] = [];
  private readonly stemHash = new Map<string, number>();
  private readonly fr = [0, 0, 0, 0];
  /** Segments of the riverside-park tributary, and the 40 m cells within RIVER_CLEAR of them (candidate segment ids per cell). */
  private readonly riverSegs: number[][] = [];
  private readonly riverCells = new Map<number, number[]>();

  constructor(readonly seed: number, readonly ctx: PlotCtx) {
    const { size, roads } = ctx;
    this.base = deriveSeed(seed, 'plots');
    this.rng = makeRng(this.base);
    for (const d of ctx.districts) this.dById.set(d.id, d);
    this.grid = new SpatialGrid<number>(size, GRID_CELL);
    this.SN = Math.ceil(size / this.SCELL);
    this.RN = Math.ceil(size / RCELL);
    this.rast = new Uint8Array(this.RN * this.RN);
    this.CN = Math.ceil(size / CLEAN);
    this.clean = new Uint8Array(this.CN * this.CN);
    for (const e of roads.edges) {
      if (roads.isRemoved(e.id)) continue;
      for (let i = 1; i < e.pts.length; i++) {
        this.sx0.push(e.pts[i - 1].x); this.sy0.push(e.pts[i - 1].y);
        this.sx1.push(e.pts[i].x); this.sy1.push(e.pts[i].y);
        this.sEdge.push(e.id);
      }
    }
    this.buildSegGrid();
    this.buildRiverClear();
    this.infos = this.buildInfos();
    for (const si of this.infos) this.infoById.set(si.st.id, si);
    this.buildJunctions();
    for (let i = 0; i < 2 * this.infos.length; i++) this.reserved.push([]);
  }

  // ------------------------------------------------------------ road segment grid

  private cellIdx(v: number): number {
    const i = Math.floor(v / this.SCELL);
    return i < 0 ? 0 : i >= this.SN ? this.SN - 1 : i;
  }

  private buildSegGrid(): void {
    const { SN, sx0, sy0, sx1, sy1 } = this;
    const nSeg = this.sEdge.length;
    const each = (k: number, fn: (c: number) => void): void => {
      for (let j = this.cellIdx(Math.min(sy0[k], sy1[k])); j <= this.cellIdx(Math.max(sy0[k], sy1[k])); j++) {
        for (let i = this.cellIdx(Math.min(sx0[k], sx1[k])); i <= this.cellIdx(Math.max(sx0[k], sx1[k])); i++) fn(j * SN + i);
      }
    };
    this.cellStart = new Int32Array(SN * SN + 1);
    for (let k = 0; k < nSeg; k++) each(k, (c) => { this.cellStart[c + 1]++; });
    for (let c = 0; c < SN * SN; c++) this.cellStart[c + 1] += this.cellStart[c];
    this.cellList = new Int32Array(this.cellStart[SN * SN]);
    const fillAt = this.cellStart.slice(0, SN * SN);
    for (let k = 0; k < nSeg; k++) each(k, (c) => { this.cellList[fillAt[c]++] = k; });
    this.segStamp = new Int32Array(nSeg);
  }

  /** Forbidden chainage for one side of a street: corners, bridges, and plots already reserved there. */
  forbidFor(si: SInfo, sd: 1 | -1): [number, number][] {
    const r = this.reserved[si.order * 2 + (sd === 1 ? 0 : 1)];
    return r.length === 0 ? si.forbid : mergeIntervals(si.forbid.map((f) => [f[0], f[1]] as [number, number]).concat(r.map((f) => [f[0], f[1]] as [number, number])));
  }

  /** Calls fn for each road segment whose cells meet the box (candidates, once each); fn returns true to stop. */
  segsIn(minX: number, minY: number, maxX: number, maxY: number, fn: (k: number) => boolean | void): void {
    const { SN, cellStart, cellList, segStamp } = this;
    const epoch = ++this.segEpoch;
    const j1 = this.cellIdx(maxY), i1 = this.cellIdx(maxX);
    for (let j = this.cellIdx(minY); j <= j1; j++) {
      for (let i = this.cellIdx(minX); i <= i1; i++) {
        const c = j * SN + i;
        for (let m = cellStart[c], me = cellStart[c + 1]; m < me; m++) {
          const k = cellList[m];
          if (segStamp[k] === epoch) continue;
          segStamp[k] = epoch;
          if (fn(k) === true) return;
        }
      }
    }
  }

  /** Calls fn once per live edge with a segment near the box. */
  edgesIn(box: Box, fn: (id: number) => boolean | void): void {
    const seen = new Set<number>();
    this.segsIn(box.minX, box.minY, box.maxX, box.maxY, (k) => {
      if (seen.has(this.sEdge[k])) return false;
      seen.add(this.sEdge[k]);
      return fn(this.sEdge[k]);
    });
  }

  /** The quad meets some road corridor (centreline +- width/2). */
  roadHit(q: Vec2[], box: Box): boolean {
    let hit = false;
    this.segsIn(box.minX - ROAD_HALF_MAX, box.minY - ROAD_HALF_MAX, box.maxX + ROAD_HALF_MAX, box.maxY + ROAD_HALF_MAX, (k) => {
      const lim = this.ctx.roads.edges[this.sEdge[k]].width / 2 + 0.3;
      const ax = this.sx0[k], ay = this.sy0[k], bx = this.sx1[k], by = this.sy1[k];
      if ((ax > bx ? ax : bx) < box.minX - lim || (ax < bx ? ax : bx) > box.maxX + lim) return false;
      if ((ay > by ? ay : by) < box.minY - lim || (ay < by ? ay : by) > box.maxY + lim) return false;
      if (quadSegDist2(q, ax, ay, bx, by) < lim * lim) { hit = true; return true; }
      return false;
    });
    return hit;
  }

  // ------------------------------------------------------------ water, rail corridor, open spaces

  natural(x: number, y: number): boolean {
    return this.ctx.isWater(x, y) || this.ctx.corridor(x, y);
  }

  /** True when the 5 m cell holding (x, y) is water or rail corridor (exact: both sources are cell-aligned). */
  private rastAt(x: number, y: number): boolean {
    const i = Math.floor(x / RCELL), j = Math.floor(y / RCELL), RN = this.RN;
    if (i < 0 || j < 0 || i >= RN || j >= RN) return true;
    const k = j * RN + i;
    let v = this.rast[k];
    if (v === 0) {
      v = this.natural((i + 0.5) * RCELL, (j + 0.5) * RCELL) ? 2 : 1;
      this.rast[k] = v;
    }
    return v === 2;
  }

  /** True when nothing in the 40 m cell is water or rail corridor (cached; water is a 10 m mask, corridor 5 m). */
  private isClean(i: number, j: number): boolean {
    const k = j * this.CN + i;
    let v = this.clean[k];
    if (v === 0) {
      v = 1;
      const x0 = i * CLEAN, y0 = j * CLEAN;
      for (let b = 0; b < CLEAN / 10 && v === 1; b++) {
        for (let a = 0; a < CLEAN / 10; a++) if (this.ctx.isWater(x0 + (a + 0.5) * 10, y0 + (b + 0.5) * 10)) { v = 2; break; }
      }
      for (let b = 0; b < CLEAN / RCELL && v === 1; b++) {
        for (let a = 0; a < CLEAN / RCELL; a++) if (this.ctx.corridor(x0 + (a + 0.5) * RCELL, y0 + (b + 0.5) * RCELL)) { v = 2; break; }
      }
      this.clean[k] = v;
    }
    return v === 1;
  }

  /** Open spaces are indexed by the 40 m cells their bounding box covers, for exact quad tests. */
  registerOpen(poly: Vec2[], id: number): void {
    this.openPolys[id] = poly;
    const bx = polyBox(poly);
    for (let j = Math.floor(bx.minY / CLEAN); j <= Math.floor(bx.maxY / CLEAN); j++) {
      for (let i = Math.floor(bx.minX / CLEAN); i <= Math.floor(bx.maxX / CLEAN); i++) {
        const k = j * this.CN + i;
        const l = this.openCells.get(k);
        if (l) l.push(id); else this.openCells.set(k, [id]);
      }
    }
  }

  private openHit(q: Vec2[], box: Box): boolean {
    if (this.openCells.size === 0) return false;
    for (let j = Math.floor(box.minY / CLEAN); j <= Math.floor(box.maxY / CLEAN); j++) {
      for (let i = Math.floor(box.minX / CLEAN); i <= Math.floor(box.maxX / CLEAN); i++) {
        const l = this.openCells.get(j * this.CN + i);
        if (l) for (const id of l) if (polyQuadOverlap(this.openPolys[id], q)) return true;
      }
    }
    return false;
  }

  /** Index the north-west tributary's segments so no plot comes within RIVER_CLEAR of its centreline. */
  private buildRiverClear(): void {
    const body = this.ctx.water?.find((b) => b.id === RIVER_PARK_BODY);
    if (!body) return;
    const { CN } = this;
    for (let i = 1; i < body.centreline.length; i++) {
      const a = body.centreline[i - 1], b = body.centreline[i];
      const id = this.riverSegs.length;
      this.riverSegs.push([a.x, a.y, b.x, b.y]);
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - RIVER_CLEAR) / CLEAN)), i1 = Math.min(CN - 1, Math.floor((Math.max(a.x, b.x) + RIVER_CLEAR) / CLEAN));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - RIVER_CLEAR) / CLEAN)), j1 = Math.min(CN - 1, Math.floor((Math.max(a.y, b.y) + RIVER_CLEAR) / CLEAN));
      for (let j = j0; j <= j1; j++) {
        for (let k = i0; k <= i1; k++) {
          const l = this.riverCells.get(j * CN + k);
          if (l) l.push(id); else this.riverCells.set(j * CN + k, [id]);
        }
      }
    }
  }

  private riverHit(q: Vec2[], box: Box): boolean {
    if (this.riverCells.size === 0) return false;
    const { CN } = this;
    for (let j = Math.max(0, Math.floor(box.minY / CLEAN)); j <= Math.min(CN - 1, Math.floor(box.maxY / CLEAN)); j++) {
      for (let i = Math.max(0, Math.floor(box.minX / CLEAN)); i <= Math.min(CN - 1, Math.floor(box.maxX / CLEAN)); i++) {
        const l = this.riverCells.get(j * CN + i);
        if (l) for (const id of l) { const g = this.riverSegs[id]; if (quadSegDist2(q, g[0], g[1], g[2], g[3]) < RIVER_CLEAR * RIVER_CLEAR) return true; }
      }
    }
    return false;
  }

  /** Exact: the footprint meets water, rail corridor, an open space or the riverside clearance. */
  blockedQuad(q: Vec2[]): boolean {
    const box = quadBox(q), CN = this.CN;
    if (this.openHit(q, box) || this.riverHit(q, box)) return true;
    const i1 = Math.floor(box.maxX / CLEAN), j1 = Math.floor(box.maxY / CLEAN);
    let all = i1 < CN && j1 < CN && box.minX >= 0 && box.minY >= 0;
    for (let j = Math.floor(box.minY / CLEAN); all && j <= j1; j++) {
      for (let i = Math.floor(box.minX / CLEAN); i <= i1; i++) if (!this.isClean(i, j)) { all = false; break; }
    }
    if (all) return false;
    const ci1 = Math.floor(box.maxX / RCELL), cj1 = Math.floor(box.maxY / RCELL);
    for (let j = Math.floor(box.minY / RCELL); j <= cj1; j++) {
      for (let i = Math.floor(box.minX / RCELL); i <= ci1; i++) {
        if (!this.rastAt((i + 0.5) * RCELL, (j + 0.5) * RCELL)) continue;
        const x = i * RCELL, y = j * RCELL;
        if (convexOverlap(q, [{ x, y }, { x: x + RCELL, y }, { x: x + RCELL, y: y + RCELL }, { x, y: y + RCELL }])) return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------ streets

  /** Streets that take frontage, most important first: class, then length descending, then id. */
  private buildInfos(): SInfo[] {
    const { roads } = this.ctx;
    return this.ctx.streets
      .filter((s) => s.cls !== 'motorway' && s.cls !== 'footpath' && s.edgeIds.length > 0 && s.line.length >= 2 && s.length > 4)
      .sort((a, b) => CLS_RANK[a.cls] - CLS_RANK[b.cls] || b.length - a.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((st, i) => ({
        st, order: i, line: new Line(st.line), w: roads.edges[st.edgeIds[0]].width, nodes: [], forbid: [], over: [],
      }));
  }

  /** Junction nodes (with outranked flags) and forbidden chainage (corner clearance, dead ends, bridges). */
  private buildJunctions(): void {
    const { roads } = this.ctx;
    for (const si of this.infos) {
      const { st, line } = si;
      const L = line.length;
      const iv: [number, number][] = [];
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
        const nid = dist(roads.nodes[e.a], p) <= dist(roads.nodes[e.b], p) ? e.a : e.b;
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
            const ot = this.infoById.get(o.streetId);
            if (ot && ot.order < si.order) out = true;
          }
          clr = Math.max(clr, o.width / 2 + 4);
        }
        si.nodes.push({ s: bd.s, x: nd.x, y: nd.y, out });
        iv.push([bd.s - clr, bd.s + clr]);
      }
      si.forbid = mergeIntervals(iv);
    }
  }

  // ------------------------------------------------------------ plots

  /** Frontage quad centred at chainage sm on side sd: front edge parallel to the local tangent. */
  makeQuad(si: SInfo, sm: number, sd: 1 | -1, w: number, d: number, sb: number, into?: Vec2[]): Vec2[] {
    const fr = this.fr;
    si.line.frame(sm, fr);
    const tx = fr[2], ty = fr[3];
    const nx = sd === 1 ? ty : -ty, ny = sd === 1 ? -tx : tx;
    // keep the frontage midpoint within plot width/2 + 12 m of the street, even beside a main road
    const off = si.w / 2 + Math.max(1.5, Math.min(sb, w / 2 + 11.5 - si.w / 2));
    const cx = fr[0] + nx * off, cy = fr[1] + ny * off;
    const hx = tx * w / 2, hy = ty * w / 2;
    if (into) {
      into[0].x = cx - hx; into[0].y = cy - hy; into[1].x = cx + hx; into[1].y = cy + hy;
      into[2].x = cx + hx + nx * d; into[2].y = cy + hy + ny * d; into[3].x = cx - hx + nx * d; into[3].y = cy - hy + ny * d;
      return into;
    }
    return [
      { x: cx - hx, y: cy - hy }, { x: cx + hx, y: cy + hy },
      { x: cx + hx + nx * d, y: cy + hy + ny * d }, { x: cx - hx + nx * d, y: cy - hy + ny * d },
    ];
  }

  inBounds(q: Vec2[]): boolean {
    const size = this.ctx.size;
    for (const p of q) if (!(p.x >= 0 && p.y >= 0 && p.x < size && p.y < size)) return false;
    return true;
  }

  /** Spatial, not by chainage: a crescent can curl back past its own far end. */
  private cornerOk(si: SInfo, q: Vec2[]): boolean {
    const c = quadCentre(q);
    for (const nd of si.nodes) {
      if (!nd.out || Math.abs(nd.x - c.x) > 120 || Math.abs(nd.y - c.y) > 120) continue;
      if (pointQuadDist2(nd, q) < CORNER_R * CORNER_R) return false;
    }
    return true;
  }

  /** Index of a committed plot overlapping q, or -1. */
  overlapIndex(q: Vec2[], box: Box): number {
    for (const k of this.grid.query(box)) {
      if (this.bx1[k] <= box.minX || this.bx0[k] >= box.maxX || this.by1[k] <= box.minY || this.by0[k] >= box.maxY) continue;
      if (convexOverlap(q, this.plots[k].footprint)) return k;
    }
    return -1;
  }

  /** Free-standing checks (no street): bounds, road, plots, water/rail/open spaces. Returns the box or null. */
  fitsFree(q: Vec2[]): Box | null {
    if (!this.inBounds(q)) return null;
    const box = quadBox(q);
    if (this.roadHit(q, box) || this.overlapIndex(q, box) >= 0 || this.blockedQuad(q)) return null;
    return box;
  }

  /**
   * All placement checks for a plot of street `si`; returns the quad's box (written into `out` when
   * given, which then holds only until the next call). On a plot collision, `lastHit` names the plot.
   */
  fits(si: SInfo, q: Vec2[], out?: Box): Box | null {
    this.lastHit = -1;
    if (!this.inBounds(q)) return null;
    if (!this.cornerOk(si, q)) return null;
    const box = quadBox(q, out);
    if (this.roadHit(q, box)) return null;
    const k = this.overlapIndex(q, box);
    if (k >= 0) { this.lastHit = k; return null; }
    if (this.blockedQuad(q)) return null;
    const c = quadCentre(q);
    if (slopeAt(this.ctx.terrain, c.x, c.y) > MAX_SLOPE) return null;
    return box;
  }

  commit(si: SInfo, q: Vec2[], box: Box, type: BuildingType, sd: 1 | -1, s0: number, s1: number, did: number, name?: string): Plot {
    let h = this.stemHash.get(si.st.id);
    if (h === undefined) { h = fnv1a32(si.st.id, this.base); this.stemHash.set(si.st.id, h); }
    const plot: Plot = {
      id: `tmp${this.plots.length}`, streetId: si.st.id, side: sd, s0: Math.max(0, s0), s1: Math.min(si.line.length, s1),
      footprint: q, districtId: did, type,
      address: name ? { street: si.st.name, name } : { street: si.st.name },
      dwellings: 0, businessUnits: 0, seed: fnv1a32(`${Math.round(s0 * 10)}|${sd}`, h),
    };
    if (RESERVES.has(type)) this.reserved[si.order * 2 + (sd === 1 ? 0 : 1)].push([plot.s0, plot.s1]);
    this.grid.insert(this.plots.length, box);
    this.bx0.push(box.minX); this.by0.push(box.minY); this.bx1.push(box.maxX); this.by1.push(box.maxY);
    this.plots.push(plot);
    return plot;
  }

  /** Random width, depth (deeper in sparse districts) and setback for a building type. */
  dims(type: BuildingType, did: number, r: Rng): { w: number; d: number; sb: number } {
    const sp = SPEC[type];
    const dt = this.dById.get(did)?.type;
    const deep = (dt && DEEP[dt]) || 1;
    return {
      w: r.range(sp.w[0], sp.w[1]),
      d: r.range(sp.d[0], sp.d[1]) * (type === 'terrace' || type === 'semi' || type === 'detached' ? deep : 1),
      sb: r.range(sp.sb[0], sp.sb[1]),
    };
  }
}
