import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot, TransitNetwork, TransitRoute } from '../model/types';
import { CAMPUS_TYPES, CIVIC_TYPES, COLORS, FOOTPRINT_MIN_Z, NEUTRAL_TYPES, ROAD_ORDER, ROAD_STYLE, SHOP_TYPES, TINT_FADE_Z, DEPOT_MIN_Z, TUNNEL_MIN_Z, PORTAL_TICK_PX, WATER_MIN_PX, TRAM_SIDE_PX, TRAM_STOP_BORDER, TRAM_STOP_EDGE, TRAM_STOP_MIN_Z, TRAM_STOP_PX, TRAM_TRACK_W, BUS_MIN_Z, BUS_LINE_W, BUS_STOP_R, BUS_STOP_RING } from './style';
import { raisedRuns } from './raisedruns';
import { stopMode } from './search';
import { stopAt } from './picking';

export const MAX_Z = 9;
const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type TileCanvas = HTMLCanvasElement | OffscreenCanvas;

function makeCanvas(w: number, h: number): TileCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

const hits = (a: BBox, b: BBox): boolean => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

function boxOf(pts: Vec2[]): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

interface Boxed<T> { item: T; box: BBox }

/** Cell size (metres) of the bus segment and bus stop grids. */
const BUS_CELL = 250;

const UG_TRACK_W = 3;
const UG_DASH = [6, 4];
const UG_STOP_R = 4;
const UG_RING = 2;

export class TileCache {
  private readonly tiles = new Map<string, TileCanvas>();
  private readonly pending = new Map<string, { z: number; tx: number; ty: number; seq: number }>();
  private seq = 0;
  private frame = 0;
  private hill: TileCanvas | null | undefined;

  private plotGrid: SpatialGrid<Plot> | null = null;
  private edgeGrid: SpatialGrid<GEdge> | null = null;
  private edgeBox = new Map<GEdge, BBox>();
  private water: Boxed<Vec2[]>[] | null = null;
  private parks: Boxed<Vec2[]>[] | null = null;
  /** The stretches of railway that are over the streets, on the way down from a raised station. */
  private raised: Boxed<Vec2[]>[] | null = null;
  private rail: Boxed<{ pts: Vec2[]; bridge: boolean; tunnel: boolean }>[] | null = null;
  private portalDirs: Map<number, Vec2> | null = null;
  private lean: boolean[] = []; // districtId -> business?

  private maxHalfWidth = 0;
  private districtBoxes: Boxed<Vec2[]>[] | null = null;
  private underground: { colour: string; track: Boxed<Vec2[]>; stops: Vec2[] }[] = [];
  /** Tram routes, ordered by route number; off[i] is vertex i's sideways shift in screen px (shared streets). */
  private trams: { colour: string; track: Boxed<Vec2[]>; off: Vec2[] }[] = [];
  private tramStops: Vec2[] = [];
  /** Bus roads, each segment once, and bus stops; drawn in busColour from BUS_MIN_Z. */
  private busSegs: SpatialGrid<[Vec2, Vec2]> | null = null;
  private busStops: SpatialGrid<Vec2> | null = null;
  private busColour = '';

  constructor(private readonly city: City, readonly tileSize = 256, private readonly maxTiles = 512) {
    for (const d of city.districts) this.lean[d.id] = d.lean === 'business';
    for (const e of city.roads.edges) if (e.width / 2 > this.maxHalfWidth) this.maxHalfWidth = e.width / 2;
  }

  /** Draw this network's underground routes from now on; every cached tile is dropped and re-rendered on request. */
  setTransit(t: TransitNetwork): void {
    // subway stops are marked at their entrances, not on the platforms under the track
    const at = new Map(t.stops.map((s) => [s.id, stopAt(this.city, s)]));
    this.underground = t.routes
      .filter((r) => r.mode === 'underground' && r.track.length >= 2)
      .map((r) => ({ colour: r.colour, track: { item: r.track, box: boxOf(r.track) }, stops: r.stopIds.map((id) => at.get(id)!).filter((p) => p) }));
    const num = (id: string) => Number(id.slice(1)) || 0;
    const trams = t.routes.filter((r) => r.mode === 'tram' && r.track.length >= 2).sort((a, b) => num(a.id) - num(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.trams = tramOffsets(trams.map((r) => r.track)).map((off, i) => ({ colour: trams[i].colour, track: { item: trams[i].track, box: boxOf(trams[i].track) }, off }));
    this.tramStops = t.stops.filter((s) => s.railNode === undefined && stopMode(t, s) === 'tram').map((s) => s.at);
    const buses = t.routes.filter((r) => r.mode === 'bus' && r.track.length >= 2);
    const segs = busSegments(buses);
    this.busSegs = null;
    if (segs.length) {
      this.busSegs = new SpatialGrid<[Vec2, Vec2]>(this.city.size, BUS_CELL);
      for (const sg of segs) this.busSegs.insert(sg, boxOf(sg));
    }
    this.busColour = buses[0]?.colour ?? '';
    this.busStops = new SpatialGrid<Vec2>(this.city.size, BUS_CELL);
    for (const s of t.stops) if (s.railNode === undefined && stopMode(t, s) === 'bus') this.busStops.insert(s.at, { minX: s.at.x, minY: s.at.y, maxX: s.at.x, maxY: s.at.y });
    this.tiles.clear();
  }

  /** Forget queued requests (the view changed; visible tiles are re-requested by the next draw). */
  clearPending(): void { this.pending.clear(); }

  get tileCount(): number { return this.tiles.size; }

  /** Cached tile, or null (and queued for rendering) when not rendered yet. */
  get(z: number, tx: number, ty: number): CanvasImageSource | null {
    const n = 1 << z;
    if (z < 0 || z > MAX_Z || tx < 0 || ty < 0 || tx >= n || ty >= n) return null;
    const key = `${z}/${tx}/${ty}`;
    const t = this.tiles.get(key);
    if (t) {
      this.tiles.delete(key); // refresh LRU position
      this.tiles.set(key, t);
      return t as CanvasImageSource;
    }
    this.pending.set(key, { z, tx, ty, seq: ++this.seq });
    return null;
  }

  /** Cached tile without queueing or LRU refresh. */
  peek(z: number, tx: number, ty: number): CanvasImageSource | null {
    return (this.tiles.get(`${z}/${tx}/${ty}`) as CanvasImageSource | undefined) ?? null;
  }

  /** Render queued tiles, most recently requested first, until budgetMs is spent (at least one). Returns tiles rendered. */
  renderPending(budgetMs: number): number {
    const t0 = now();
    this.frame++;
    let done = 0;
    while (this.pending.size > 0) {
      if (done > 0 && now() - t0 >= budgetMs) break;
      let bestKey = '';
      let best = -1;
      for (const [k, p] of this.pending) {
        if (p.seq > best) { best = p.seq; bestKey = k; }
      }
      const p = this.pending.get(bestKey)!;
      this.pending.delete(bestKey);
      const t = this.render(p.z, p.tx, p.ty);
      done++;
      if (!t) continue;
      this.tiles.set(bestKey, t);
      while (this.tiles.size > this.maxTiles) {
        const oldest = this.tiles.keys().next().value as string;
        this.tiles.delete(oldest);
      }
    }
    // Drop requests nobody has repeated for a while (the view moved on).
    if (this.pending.size > 0 && this.frame % 30 === 0) {
      const cutoff = this.seq - 400;
      for (const [k, p] of this.pending) if (p.seq < cutoff) this.pending.delete(k);
    }
    return done;
  }

  hasPending(): boolean { return this.pending.size > 0; }

  /** Unit direction of the track leaving a portal node, from its first rail edge. */
  private portalDir(id: number): Vec2 | null {
    if (!this.portalDirs) {
      this.portalDirs = new Map();
      for (const e of this.city.rail.edges) {
        for (const [node, from, to] of [[e.a, e.pts[0], e.pts[1]], [e.b, e.pts[e.pts.length - 1], e.pts[e.pts.length - 2]]] as const) {
          if (this.portalDirs.has(node) || !to) continue;
          const l = Math.hypot(to.x - from.x, to.y - from.y);
          if (l > 0) this.portalDirs.set(node, { x: (to.x - from.x) / l, y: (to.y - from.y) / l });
        }
      }
    }
    return this.portalDirs.get(id) ?? null;
  }

  // ---- indices -----------------------------------------------------------

  private plotsIn(box: BBox): Plot[] {
    if (!this.plotGrid) {
      const g = new SpatialGrid<Plot>(this.city.size, 200);
      for (const p of this.city.plots) g.insert(p, boxOf(p.footprint));
      this.plotGrid = g;
    }
    return this.plotGrid.query(box);
  }

  private edgesIn(box: BBox): GEdge[] {
    if (!this.edgeGrid) {
      const g = new SpatialGrid<GEdge>(this.city.size, 300);
      for (const e of this.city.roads.edges) {
        if (e.within) continue; // inside a station
        const b = boxOf(e.pts);
        this.edgeBox.set(e, b);
        g.insert(e, b);
      }
      this.edgeGrid = g;
    }
    return this.edgeGrid.query(box).filter((e) => hits(this.edgeBox.get(e)!, box));
  }

  private static polys(list: Vec2[][]): Boxed<Vec2[]>[] {
    return list.map((p) => ({ item: p, box: boxOf(p) }));
  }

  // ---- drawing -----------------------------------------------------------

  private hillshade(): TileCanvas | null {
    if (this.hill !== undefined) return this.hill;
    this.hill = null;
    const t = this.city.terrain;
    const w = t.w, h = t.h;
    if (!(w > 2 && h > 2)) return null;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d') as Ctx | null;
    if (!ctx || typeof ctx.createImageData !== 'function') return null;
    const img = ctx.createImageData(w, h);
    const d = img.data;
    const H = t.height;
    const k = 3 / (2 * t.cell);
    for (let j = 0; j < h; j++) {
      const j0 = j > 0 ? j - 1 : j, j1 = j < h - 1 ? j + 1 : j;
      for (let i = 0; i < w; i++) {
        const i0 = i > 0 ? i - 1 : i, i1 = i < w - 1 ? i + 1 : i;
        const gx = (H[j * w + i1] - H[j * w + i0]) * k;
        const gy = (H[j1 * w + i] - H[j0 * w + i]) * k;
        const s = (gx + gy) * 0.7071; // light from the north-west
        const a = Math.min(0.2, Math.abs(s) * 0.6);
        const o = (j * w + i) * 4;
        const v = s > 0 ? 255 : 70;
        d[o] = v; d[o + 1] = v; d[o + 2] = v + (s > 0 ? 0 : 20);
        d[o + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    this.hill = c;
    return c;
  }

  private render(z: number, tx: number, ty: number): TileCanvas | null {
    const S = this.tileSize;
    const canvas = makeCanvas(S, S);
    const ctx = canvas.getContext('2d') as Ctx | null;
    if (!ctx) return null;
    const city = this.city;
    const span = city.size / (1 << z);
    const x0 = tx * span, y0 = ty * span;
    const k = S / span; // px per metre
    const mpp = 1 / k;
    // Wide roads whose centreline is just outside the tile still reach into it.
    const margin = this.maxHalfWidth + 12 * mpp;
    const box: BBox = { minX: x0 - margin, minY: y0 - margin, maxX: x0 + span + margin, maxY: y0 + span + margin };

    // land
    ctx.fillStyle = COLORS.land;
    ctx.fillRect(0, 0, S, S);
    const hill = this.hillshade();
    if (hill) {
      const t = city.terrain;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(hill as CanvasImageSource, x0 / t.cell, y0 / t.cell, span / t.cell, span / t.cell, 0, 0, S, S);
    }

    const trace = (pts: Vec2[], close: boolean) => {
      let lx = (pts[0].x - x0) * k, ly = (pts[0].y - y0) * k;
      ctx.moveTo(lx, ly);
      const n = pts.length;
      for (let i = 1; i < n; i++) {
        const px = (pts[i].x - x0) * k, py = (pts[i].y - y0) * k;
        if (i < n - 1 && Math.abs(px - lx) < 0.4 && Math.abs(py - ly) < 0.4) continue;
        ctx.lineTo(px, py);
        lx = px; ly = py;
      }
      if (close) ctx.closePath();
    };

    // district tints (low zoom only), under everything else
    if (z < TINT_FADE_Z) {
      if (!this.districtBoxes) this.districtBoxes = city.districts.map((d) => ({ item: d.polygon, box: boxOf(d.polygon) }));
      const base = z <= 2 ? 0.24 : z === 3 ? 0.18 : 0.1;
      for (const dtype of [false, true]) {
        for (const centre of [false, true]) {
          const col = dtype ? COLORS.tintBusiness : COLORS.tintHousing;
          ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${centre ? base * 1.5 : base})`;
          ctx.beginPath();
          let any = false;
          city.districts.forEach((d, i) => {
            if ((d.lean === 'business') !== dtype || (d.type === 'centre') !== centre) return;
            const db = this.districtBoxes![i];
            if (d.polygon.length < 3 || !hits(db.box, box)) return;
            trace(d.polygon, true);
            any = true;
          });
          if (any) ctx.fill();
        }
      }
    }

    // open spaces
    if (!this.parks) this.parks = TileCache.polys(city.openSpaces.map((o) => o.polygon));
    ctx.fillStyle = COLORS.park;
    ctx.beginPath();
    for (const p of this.parks) if (hits(p.box, box)) trace(p.item, true);
    ctx.fill();

    // water
    if (!this.water) this.water = TileCache.polys(city.water.map((w) => w.polygon));
    ctx.fillStyle = COLORS.water;
    ctx.beginPath();
    for (const p of this.water) if (hits(p.box, box)) trace(p.item, true);
    ctx.fill();
    ctx.strokeStyle = COLORS.water;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [i, wb] of city.water.entries()) {
      const mp = WATER_MIN_PX[wb.kind] ?? 0;
      if (!mp || wb.centreline.length < 2 || !hits(this.water[i].box, box)) continue;
      ctx.lineWidth = mp;
      ctx.beginPath();
      trace(wb.centreline, false);
      ctx.stroke();
    }

    // the big stations, under their tracks
    const layHalls = (up: boolean): void => {
      ctx.fillStyle = COLORS.hall;
      ctx.beginPath();
      for (const n of city.rail.nodes) if (!!n.hall?.up === up) for (const p of n.hall?.plan ?? []) if (hits(boxOf(p), box)) trace(p, true);
      ctx.fill();
    };
    layHalls(false);

    // the depots: the yard, its shed and its sidings
    for (const n of city.rail.nodes) for (const d of n.hall?.depots ?? []) if (z >= DEPOT_MIN_Z && hits(boxOf([...d.plan.yard, d.at]), box)) {
      for (const [part, colour] of [[d.plan.yard, COLORS.yard], [d.plan.shed, COLORS.hall]] as const) { ctx.fillStyle = colour; ctx.beginPath(); trace(part, true); ctx.fill(); }
      ctx.strokeStyle = COLORS.rail;
      ctx.lineWidth = Math.max(0.7, 1.5 * k);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (const t of d.tracks) trace(t.pts, false);
      ctx.stroke();
    }

    // rail
    if (!this.rail) this.rail = city.rail.edges.map((e) => ({ item: { pts: e.pts, bridge: e.bridge, tunnel: e.tunnel }, box: boxOf(e.pts) }));
    const railW = Math.max(1.4, 3 * k);
    // tunnels: thin dashed grey under the roads and plots drawn after this
    if (z >= TUNNEL_MIN_Z) {
      const sel = this.rail.filter((r) => r.item.tunnel && hits(r.box, box));
      if (sel.length) {
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = COLORS.railTunnel;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (const r of sel) trace(r.item.pts, false);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    const layRail = (lines: Vec2[][], over: boolean): void => {
      if (!lines.length) return;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      const stroke = (colour: string, width: number, dash: number[]): void => {
        ctx.strokeStyle = colour;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.beginPath();
        for (const pts of lines) trace(pts, false);
        ctx.stroke();
      };
      if (over) stroke(COLORS.bridgeCasing, railW + 2, []);
      stroke(COLORS.rail, railW, [railW * 3 + 2, railW * 2 + 1]);
      ctx.setLineDash([]);
    };
    for (const bridge of [false, true]) layRail(this.rail.filter((r) => !r.item.tunnel && r.item.bridge === bridge && hits(r.box, box)).map((r) => r.item.pts), bridge);

    // portals: a short tick across the track where it goes underground
    if (z >= TUNNEL_MIN_Z) {
      const tick = PORTAL_TICK_PX;
      ctx.strokeStyle = COLORS.rail;
      ctx.lineWidth = 2;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (const n of city.rail.nodes) {
        if (!n.portal || n.x < box.minX || n.x > box.maxX || n.y < box.minY || n.y > box.maxY) continue;
        const dir = this.portalDir(n.id);
        if (!dir) continue;
        const px = (n.x - x0) * k, py = (n.y - y0) * k;
        ctx.moveTo(px - dir.y * tick, py + dir.x * tick);
        ctx.lineTo(px + dir.y * tick, py - dir.x * tick);
      }
      ctx.stroke();
    }

    // roads
    const edges = this.edgesIn(box);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const strokeClass = (list: GEdge[], cls: (typeof ROAD_ORDER)[number], bridge: boolean) => {
      if (!list.length) return;
      const st = ROAD_STYLE[cls];
      // width varies by edge; bucket by rounded pixel width to keep path batching.
      const buckets = new Map<number, GEdge[]>();
      for (const e of list) {
        const wpx = Math.max(st.minPx, e.width * k);
        const key = Math.round(wpx * 2) / 2;
        const b = buckets.get(key);
        if (b) b.push(e); else buckets.set(key, [e]);
      }
      const dashed = cls === 'footpath';
      ctx.lineCap = bridge ? 'butt' : 'round';
      for (const pass of [0, 1]) {
        if (pass === 0 && !bridge && st.casePx === 0) continue;
        for (const [wpx, es] of buckets) {
          ctx.beginPath();
          for (const e of es) trace(e.pts, false);
          if (pass === 0) {
            ctx.strokeStyle = bridge ? COLORS.bridgeCasing : st.casing;
            ctx.lineWidth = wpx + 2 * (bridge ? st.casePx + 0.8 : st.casePx);
            ctx.setLineDash([]);
          } else {
            ctx.strokeStyle = st.fill;
            ctx.lineWidth = wpx;
            ctx.setLineDash(dashed ? [3, 2] : []);
          }
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    };
    for (const bridge of [false, true]) {
      for (const cls of ROAD_ORDER) {
        if (z < ROAD_STYLE[cls].minZ) continue;
        strokeClass(edges.filter((e) => e.cls === cls && !!e.bridge === bridge), cls, bridge);
      }
    }

    // footprints
    if (z >= FOOTPRINT_MIN_Z) {
      const groups: [string, Plot[]][] = [[COLORS.housing, []], [COLORS.business, []], [COLORS.shopping, []], [COLORS.neutral, []], [COLORS.campus, []], [COLORS.civic, []]];
      for (const p of this.plotsIn(box)) {
        const fp = p.footprint;
        if (fp.length < 3) continue;
        if (CAMPUS_TYPES.has(p.type)) groups[4][1].push(p);
        else if (CIVIC_TYPES.has(p.type)) groups[5][1].push(p);
        else if (SHOP_TYPES.has(p.type)) groups[2][1].push(p);
        else if (NEUTRAL_TYPES.has(p.type)) groups[3][1].push(p);
        else if (this.lean[p.districtId]) groups[1][1].push(p);
        else groups[0][1].push(p);
      }
      for (const [colour, ps] of groups) {
        if (!ps.length) continue;
        ctx.fillStyle = colour;
        ctx.beginPath();
        for (const p of ps) {
          const f = p.footprint;
          ctx.moveTo((f[0].x - x0) * k, (f[0].y - y0) * k);
          for (let i = 1; i < f.length; i++) ctx.lineTo((f[i].x - x0) * k, (f[i].y - y0) * k);
          ctx.closePath();
        }
        ctx.fill();
        if (z >= 7) {
          ctx.strokeStyle = 'rgba(90,70,40,0.35)';
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
      }
    }

    // the raised stations, and their tracks again where they go over all that
    layHalls(true);
    this.raised ??= raisedRuns(city).map((item) => ({ item, box: boxOf(item) }));
    layRail(this.raised.filter((r) => hits(r.box, box)).map((r) => r.item), true);

    // bus roads: above the plots, below the trams; one plain line however many routes share a road, then the stops
    if (z >= BUS_MIN_Z && this.busSegs) {
      const m = (BUS_LINE_W / 2) * mpp;
      const segBox = { minX: x0 - m, minY: y0 - m, maxX: x0 + span + m, maxY: y0 + span + m };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([]);
      ctx.strokeStyle = this.busColour;
      ctx.lineWidth = BUS_LINE_W;
      ctx.beginPath();
      for (const [a, b] of this.busSegs.query(segBox)) {
        if (Math.max(a.x, b.x) < x0 - m || Math.max(a.y, b.y) < y0 - m || Math.min(a.x, b.x) > x0 + span + m || Math.min(a.y, b.y) > y0 + span + m) continue;
        ctx.moveTo((a.x - x0) * k, (a.y - y0) * k);
        ctx.lineTo((b.x - x0) * k, (b.y - y0) * k);
      }
      ctx.stroke();
      const r = (BUS_STOP_R + BUS_STOP_RING) * mpp;
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = BUS_STOP_RING;
      for (const p of this.busStops!.query({ minX: x0 - r, minY: y0 - r, maxX: x0 + span + r, maxY: y0 + span + r })) {
        if (p.x < x0 - r || p.y < y0 - r || p.x > x0 + span + r || p.y > y0 + span + r) continue;
        ctx.beginPath();
        ctx.arc((p.x - x0) * k, (p.y - y0) * k, BUS_STOP_R, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // tram routes: above the plots, below the underground; routes on a shared street side by side, a fixed width
    if (this.trams.length) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([]);
      ctx.lineWidth = TRAM_TRACK_W;
      for (const r of this.trams) {
        if (!hits(r.track.box, box)) continue;
        const pts = r.track.item;
        ctx.strokeStyle = r.colour;
        ctx.beginPath();
        ctx.moveTo((pts[0].x - x0) * k + r.off[0].x, (pts[0].y - y0) * k + r.off[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo((pts[i].x - x0) * k + r.off[i].x, (pts[i].y - y0) * k + r.off[i].y);
        ctx.stroke();
      }
      if (z >= TRAM_STOP_MIN_Z) {
        const h = TRAM_STOP_PX / 2, m = (h + TRAM_STOP_BORDER) * mpp;
        ctx.beginPath();
        let any = false;
        for (const p of this.tramStops) {
          if (p.x < x0 - m || p.y < y0 - m || p.x > x0 + span + m || p.y > y0 + span + m) continue;
          const cx = (p.x - x0) * k, cy = (p.y - y0) * k;
          ctx.moveTo(cx - h, cy - h); ctx.lineTo(cx + h, cy - h); ctx.lineTo(cx + h, cy + h); ctx.lineTo(cx - h, cy + h);
          ctx.closePath();
          any = true;
        }
        if (any) {
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = TRAM_STOP_EDGE;
          ctx.lineWidth = TRAM_STOP_BORDER;
          ctx.stroke();
        }
      }
    }

    // underground routes: above the plots (labels are drawn over the tiles), a fixed width at every zoom
    if (this.underground.length) {
      const m = UG_STOP_R + UG_RING;
      const near = (p: Vec2) => p.x >= x0 - m * mpp && p.y >= y0 - m * mpp && p.x <= x0 + span + m * mpp && p.y <= y0 + span + m * mpp;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const u of this.underground) {
        if (!hits(u.track.box, box)) continue;
        ctx.strokeStyle = u.colour;
        ctx.lineWidth = UG_TRACK_W;
        ctx.setLineDash(UG_DASH);
        ctx.beginPath();
        trace(u.track.item, false);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const u of this.underground) {
        ctx.strokeStyle = u.colour;
        ctx.lineWidth = UG_RING;
        ctx.fillStyle = '#ffffff';
        for (const p of u.stops) {
          if (!near(p)) continue;
          ctx.beginPath();
          ctx.arc((p.x - x0) * k, (p.y - y0) * k, UG_STOP_R, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    return canvas;
  }
}

/** Each road segment used by any bus route, once (endpoints as in the tracks, in first-seen order). */
export function busSegments(routes: TransitRoute[]): [Vec2, Vec2][] {
  const seen = new Set<string>();
  const out: [Vec2, Vec2][] = [];
  for (const r of routes) {
    for (let i = 1; i < r.track.length; i++) {
      const a = r.track[i - 1], b = r.track[i];
      const ka = `${a.x},${a.y}`, kb = `${b.x},${b.y}`;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Sideways screen-pixel shifts so that tram routes sharing a road segment are drawn side by side: on a segment used by
 * n routes, the i-th (in the given order) sits (i - (n - 1) / 2) * TRAM_SIDE_PX from the centreline, on the same side
 * whichever way each route runs. A vertex takes the mean of its segments' shifts.
 */
export function tramOffsets(tracks: Vec2[][]): Vec2[][] {
  const pk = (p: Vec2) => `${p.x},${p.y}`;
  const users = new Map<string, number[]>();
  const segKey = (a: Vec2, b: Vec2) => { const ka = pk(a), kb = pk(b); return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`; };
  tracks.forEach((tr, ri) => {
    for (let i = 1; i < tr.length; i++) {
      const key = segKey(tr[i - 1], tr[i]);
      const u = users.get(key);
      if (!u) users.set(key, [ri]);
      else if (u[u.length - 1] !== ri) u.push(ri);
    }
  });
  return tracks.map((tr, ri) => {
    const seg: (Vec2 | null)[] = [];
    for (let i = 1; i < tr.length; i++) {
      const a = tr[i - 1], b = tr[i];
      const u = users.get(segKey(a, b))!;
      const len = Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
      if (u.length < 2 || len === 0) { seg.push(len === 0 ? null : { x: 0, y: 0 }); continue; }
      // the canonical direction runs from the lower key to the higher, so the normal is the same for every route
      const [p, q] = pk(a) < pk(b) ? [a, b] : [b, a];
      const d = (u.indexOf(ri) - (u.length - 1) / 2) * TRAM_SIDE_PX;
      seg.push({ x: (-(q.y - p.y) / len) * d, y: ((q.x - p.x) / len) * d });
    }
    return tr.map((_, i) => {
      const adj = [seg[i - 1], seg[i]].filter((v): v is Vec2 => !!v);
      if (!adj.length) return { x: 0, y: 0 };
      return { x: adj.reduce((s, v) => s + v.x, 0) / adj.length, y: adj.reduce((s, v) => s + v.y, 0) / adj.length };
    });
  });
}
