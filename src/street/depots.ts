// The depots of the big stations: where there is open ground beside the railway a little way out, a lead leaves the track and fans
// out into open sidings and an engine shed. Laid out after the stations (street/termini.ts), and only drawn, like them.
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, Depot, GEdge, Grade, Plot, RailEdge, RailNode } from '../model/types';
import { RAIL_BED, RAIL_TRACK, dipAt } from './cuttings';
import { BANK_REACH, GROUND_STEP, gradesIn, levelled, uncut } from './ground';
import { ROOF, TRACKS } from './hall';

/** Along a depot, from where its lead leaves the railway: the fence and the level part, the shed, and the buffers (m). */
export const YARD = { from: 48, shed: 107, shedTo: 164, end: 166, to: 170 } as const;
/** Its near fence, from the middle of the railway (m). */
export const FENCE = 8.2;
/** What may be built, the most first: how far across each track is, from the railway, the shed's walls, and the far fence (m). */
const KINDS = [
  { ys: [11, 15.5, 22.2, 27], y0: 19.2, y1: 30, wide: 31.6 },
  { ys: [11, 17.6], y0: 14.6, y1: 20.6, wide: 22.2 },
];
/** At the most this many for a station, one to a pair of tracks. */
const MOST = 2;
/** Looked for no further out than this, in these steps; and what a crossover and the gap to it take (m). */
const FAR = 1400, HOP = 20, CROSS = 30, GAP = 6;
/** No nearer than this to the next station (m). */
const STATION = 90;
/** The tightest that a lead turns (its radius), and a gentle one (m). */
const TIGHT = 55, GENTLE = 70;
/** What it keeps from buildings, from the pavement, from other railways and from water (m). */
const BUILT = 4, ROAD = 3, RAIL = 7, WET = GROUND_STEP * 1.5;
/** The steepest the sidings may be, and the most by which the ground there may be raised or dug away (m). */
const RISE = 0.02, CHANGE = 3.5;
/** Half the width of the level strip under a lead (m). */
const STRIP = 2.6;
/** The railway's own ground is left as it is this far from its middle (m). */
const BESIDE = 5.2;
const SAMPLES = 24;
const kerb = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 } as const;

export const depotPoint = (d: Pick<Depot, 'at' | 'along' | 'side'>, x: number, y: number): Vec2 =>
  ({ x: d.at.x + d.along.x * x - d.along.y * d.side * y, y: d.at.y + d.along.y * x + d.along.x * d.side * y });
/** Whether p is in a depot, or within `r` of its fence or its leads. */
export function inDepot(d: Depot, p: Vec2, r: number): boolean {
  const dx = p.x - d.at.x, dy = p.y - d.at.y, x = dx * d.along.x + dy * d.along.y, y = d.side * (dy * d.along.x - dx * d.along.y);
  if (x < -20 - r || x > YARD.to + r || y < -40 || y > d.wide + r) return false;
  return (x > YARD.from - r && y > FENCE - r) || d.tracks.some((t) => projectToPolyline(t.pts, p).dist < 1.8 + r);
}
/** Where the trains that are kept in it stand: the middle of each, on its track. One open siding of the bigger kind is left free. */
export const berthsOf = (d: Depot): { track: number; x: number }[] =>
  d.tracks.flatMap((t, track) => (d.tracks.length > 2 && track === 0 ? [] : [{ track, x: t.y > d.shed.y0 ? (YARD.shed + YARD.shedTo) / 2 : YARD.end - 28.5 }]));
export const depotsOf = (city: City): Depot[] => city.rail.nodes.flatMap((n) => n.hall?.depots ?? []);

interface Near { plots: SpatialGrid<Plot>; roads: SpatialGrid<GEdge>; rail: SpatialGrid<RailEdge> }
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** The way out from a big station by one of its pairs of tracks, up to the next station or where lines meet. */
function wayOut(n: RailNode, edge: number, at: Map<number, RailEdge[]>, nodes: Map<number, RailNode>): { e: RailEdge; back: boolean; from: number; to: number; before: number }[] {
  const out: ReturnType<typeof wayOut> = [];
  let e = at.get(n.id)!.find((x) => x.id === edge)!, id = n.id, before = -TRACKS;
  for (;;) {
    const back = e.a !== id, next = back ? e.a : e.b, total = polylineLength(e.pts), stop = nodes.get(next)!, on = (at.get(next) ?? []).filter((x) => x !== e);
    out.push({ e, back, from: out.length ? 0 : TRACKS + ROOF + 2 + CROSS + GAP, to: total - (stop.station ? STATION : 0), before });
    before += total;
    if (stop.station || on.length !== 1 || on[0].tunnel || before > FAR) return out;
    id = next; e = on[0];
  }
}

/** The height that a railway is drawn from, where it is not in a cutting. */
const railAt = (city: City, p: Vec2, dir: Vec2): number => Math.max(...[0, RAIL_BED, -RAIL_BED].map((o) => uncut(city, { x: p.x - dir.y * o, y: p.y + dir.x * o })));

function build(city: City, w: Near, e: RailEdge, back: boolean, s0: number, side: 1 | -1, kind: typeof KINDS[number], taken: Set<number>): { depot: Omit<Depot, 'name'>; grades: Grade[]; cells: number[] } | null {
  const pts = back ? [...e.pts].reverse() : e.pts, total = polylineLength(pts), on = (s: number): { pt: Vec2; dir: Vec2 } => pointAtChainage(pts, s);
  const start = on(s0), beside = on(Math.min(total, s0 + (YARD.from + YARD.end) / 2));
  if (start.dir.x * beside.dir.x + start.dir.y * beside.dir.y < 0.94) return null;
  const { dir: along, pt } = beside, off = (pt.x - start.pt.x) * along.x + (pt.y - start.pt.y) * along.y, d = { at: { x: pt.x - along.x * off, y: pt.y - along.y * off }, along, side };
  /** Whether nothing is at p, or so near as to matter; `own`: its own railway may be. */
  const free = (p: Vec2, own: boolean): boolean => {
    if (p.x < 60 || p.y < 60 || p.x > city.size - 60 || p.y > city.size - 60) return false;
    for (const q of w.rail.query(around(p, RAIL))) if (!(own && q === e) && projectToPolyline(q.pts, p).dist < RAIL) return false;
    for (const q of w.plots.query(around(p, BUILT))) if (pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist < BUILT) return false;
    for (const q of w.roads.query(around(p, 25))) if (projectToPolyline(q.pts, p).dist < q.width / 2 + kerb[q.cls] + ROAD) return false;
    return city.water.every((b) => { const c = waterBox(b); return p.x < c.minX - WET || p.x > c.maxX + WET || p.y < c.minY - WET || p.y > c.maxY + WET || (!pointInPolygon(p, b.polygon) && projectToPolyline([...b.polygon, b.polygon[0]], p).dist >= WET); });
  };
  for (const step of [30, 6]) for (let x: number = YARD.from; x <= YARD.to; x += step) for (const t of step > 6 ? [0, 1] : [0, 0.25, 0.5, 0.75, 1]) if (!free(depotPoint(d, x, FENCE + (kind.wide - FENCE) * t), false)) return null;
  // the crossover and the first of the lead: on the railway, on its own ground, with no road or path across
  for (let s = s0 - CROSS - GAP; s <= s0 + YARD.from; s += 4) if (dipAt(city, e, back ? total - s : s) > 0 || !free(on(s).pt, true)) return null;
  const rail = (s: number): number => { const { pt, dir } = on(Math.max(0, Math.min(total, s))); return railAt(city, pt, dir); };
  const first = rail(s0 + 20), rise = Math.max(-RISE, Math.min(RISE, (rail(s0 + YARD.end) - first) / (YARD.end - 20))), base = first - rise * 20;
  const tracks: Depot['tracks'] = [];
  for (const y of kind.ys) {
    const a = { x: start.pt.x - start.dir.y * side * RAIL_TRACK, y: start.pt.y + start.dir.x * side * RAIL_TRACK };
    const long = Math.sqrt(6 * GENTLE * (y - RAIL_TRACK)), b = depotPoint(d, long, y), l = dist(a, b) * 0.42;
    const p = { x: a.x + start.dir.x * l, y: a.y + start.dir.y * l }, q = { x: b.x - along.x * l, y: b.y - along.y * l }, way: Vec2[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES, u = 1 - t, k = [u * u * u, 3 * t * u * u, 3 * t * t * u, t * t * t];
      way.push({ x: k[0] * a.x + k[1] * p.x + k[2] * q.x + k[3] * b.x, y: k[0] * a.y + k[1] * p.y + k[2] * q.y + k[3] * b.y });
    }
    for (let i = 1; i < SAMPLES; i++) {
      const ax = way[i].x - way[i - 1].x, ay = way[i].y - way[i - 1].y, bx = way[i + 1].x - way[i].x, by = way[i + 1].y - way[i].y, la = dist(way[i - 1], way[i]), lb = dist(way[i], way[i + 1]);
      if (ax * bx + ay * by <= 0 || Math.abs(ax * by - ay * bx) * TIGHT > (la * la * lb + lb * lb * la) / 2) return null;
    }
    for (let x = long + 6; x < YARD.end - 1; x += 6) way.push(depotPoint(d, x, y));
    way.push(depotPoint(d, YARD.end, y));
    const z = way.map((v) => {
      const { s, dist: far } = projectToPolyline(pts, v), x = (v.x - d.at.x) * along.x + (v.y - d.at.y) * along.y, t = Math.max(0, Math.min(1, (far - 2.5) / 7)), m = t * t * (3 - 2 * t);
      return rail(s) * (1 - m) + (base + rise * x) * m;
    });
    // it is no steeper on its way there than a train climbs
    for (let i = 1; i < way.length; i++) if (Math.abs(z[i] - z[i - 1]) > 0.05 * dist(way[i - 1], way[i]) + 0.02) return null;
    for (let i = 0; i < way.length; i += 2) if (!free(way[i], true)) return null;
    tracks.push({ pts: way, z, y });
  }
  const mid = (FENCE + kind.wide) / 2, half = (kind.wide - FENCE) / 2, h = (x: number): number => base + rise * x;
  for (let x: number = YARD.from; x <= YARD.to; x += 20) for (const y of [FENCE, mid, kind.wide]) if (Math.abs(uncut(city, depotPoint(d, x, y)) - h(x)) > CHANGE) return null;
  const grades: Grade[] = [{ a: depotPoint(d, YARD.from, mid), b: depotPoint(d, YARD.to, mid), za: h(YARD.from), zb: h(YARD.to), wa: half, wb: half, square: true }];
  for (const t of tracks) for (let i = 1; i < t.pts.length; i++) {
    const [p, q] = [t.pts[i - 1], t.pts[i]];
    if (projectToPolyline(pts, p).dist < BESIDE + STRIP + 0.4) continue;
    grades.push({ a: p, b: q, za: t.z[i - 1], zb: t.z[i], wa: STRIP, wb: STRIP });
    if ((q.x - d.at.x) * along.x + (q.y - d.at.y) * along.y > YARD.from) break;
  }
  // nothing that is there stands on ground that changes
  const cells = new Map<number, Grade[]>();
  for (const g of grades) {
    const r = Math.max(g.wa, g.wb) * (g.square ? 1.5 : 1) + BANK_REACH, lo = (v: number): number => Math.floor((v - r) / GROUND_STEP), hi = (v: number): number => Math.floor((v + r) / GROUND_STEP);
    for (let i = lo(Math.min(g.a.x, g.b.x)); i <= hi(Math.max(g.a.x, g.b.x)); i++) for (let j = lo(Math.min(g.a.y, g.b.y)); j <= hi(Math.max(g.a.y, g.b.y)); j++) {
      const k = i * 1e6 + j, l = cells.get(k);
      if (l) { l.push(g); continue; }
      if (taken.has(k) || gradesIn(city, i, j)) return null;
      cells.set(k, [g]);
    }
  }
  for (const [k, list] of cells) {
    const i = Math.floor(k / 1e6), c = { x: i * GROUND_STEP + 5, y: (k - i * 1e6) * GROUND_STEP + 5 }, box = around(c, 5);
    const rails = w.rail.query(around(c, 5 + BESIDE)), roads = w.roads.query(around(c, 30)), plots = w.plots.query(around(c, 7)), wet = city.water.filter((b) => { const q = waterBox(b); return box.minX < q.maxX + WET && box.maxX > q.minX - WET && box.minY < q.maxY + WET && box.maxY > q.minY - WET; });
    if (!rails.length && !roads.length && !plots.length && !wet.length) continue;
    for (let u = 1; u < GROUND_STEP; u += 2) for (let v = 1; v < GROUND_STEP; v += 2) {
      const p = { x: box.minX + u, y: box.minY + v }, land = uncut(city, p);
      if (Math.abs(levelled(list, p, land) - land) < 0.001) continue;
      if (rails.some((q) => projectToPolyline(q.pts, p).dist < BESIDE)) return null;
      if (roads.some((q) => projectToPolyline(q.pts, p).dist < q.width / 2 + kerb[q.cls] + 0.5)) return null;
      if (plots.some((q) => pointInPolygon(p, q.footprint) || projectToPolyline([...q.footprint, q.footprint[0]], p).dist < 1.5)) return null;
      if (wet.some((b) => pointInPolygon(p, b.polygon) || projectToPolyline([...b.polygon, b.polygon[0]], p).dist < WET)) return null;
    }
  }
  const box = (x0: number, x1: number, y0: number, y1: number): Vec2[] => [depotPoint(d, x0, y0), depotPoint(d, x1, y0), depotPoint(d, x1, y1), depotPoint(d, x0, y1)];
  const cross: [number, number] = [s0 - CROSS - GAP, s0 - GAP];
  return {
    depot: { edge: e.id, cross: back ? [total - cross[1], total - cross[0]] : cross, ...d, base, rise, wide: kind.wide, tracks, shed: { y0: kind.y0, y1: kind.y1 }, plan: { yard: box(YARD.from, YARD.to, FENCE, kind.wide), shed: box(YARD.shed, YARD.shedTo, kind.y0, kind.y1) } },
    grades, cells: [...cells.keys()],
  };
}
const boxes = new WeakMap<object, BBox>();
function waterBox(b: City['water'][number]): BBox { let c = boxes.get(b); if (!c) { c = bbox(b.polygon); boxes.set(b, c); } return c; }

/** The depots of every big station of a city whose stations are laid out: added to them, with the levelling that they need. */
export function addDepots(city: City): RailNode[] {
  const halls = city.rail.nodes.filter((n) => n.hall);
  if (!halls.length) return city.rail.nodes;
  const w: Near = { plots: new SpatialGrid(city.size, 100), roads: new SpatialGrid(city.size, 100), rail: new SpatialGrid(city.size, 100) };
  const near = (b: BBox): boolean => halls.some((n) => b.maxX > n.x - FAR - 300 && b.minX < n.x + FAR + 300 && b.maxY > n.y - FAR - 300 && b.minY < n.y + FAR + 300);
  const put = <T,>(g: SpatialGrid<T>, x: T, b: BBox): void => { if (near(b)) g.insert(x, b); };
  for (const p of city.plots) if (p.type !== 'gap_site') put(w.plots, p, bbox(p.footprint));
  for (const e of city.roads.edges) put(w.roads, e, bbox(e.pts));
  const at = new Map<number, RailEdge[]>(), nodes = new Map(city.rail.nodes.map((n) => [n.id, n]));
  for (const e of [...city.rail.edges].sort((a, b) => a.id - b.id)) { if (!e.tunnel) put(w.rail, e, bbox(e.pts)); for (const id of [e.a, e.b]) { const l = at.get(id); if (l) l.push(e); else at.set(id, [e]); } }
  const taken = new Set<number>(), made = new Map<number, RailNode>(), used = new Set<number>();
  for (const n of halls) {
    const found: { out: number; lane: number; got: NonNullable<ReturnType<typeof build>> }[] = [];
    n.hall!.lanes.forEach(({ edge }, lane) => {
      // the nearest with the most tracks; a small one if there is no room for that
      for (const kind of KINDS) for (const { e, back, from, to, before } of wayOut(n, edge, at, nodes)) {
        if (e.bridge || e.tunnel || used.has(e.id)) continue;
        for (let s = from + CROSS + GAP; s + YARD.from < to && before + s < FAR; s += HOP) for (const side of [1, -1] as const) {
          if (Math.min(polylineLength(e.pts), s + YARD.end) > to) continue;
          const got = build(city, w, e, back, s, side, kind, taken);
          if (got) { found.push({ out: before + s, lane, got }); return; }
        }
      }
    });
    found.sort((a, b) => a.out - b.out || a.lane - b.lane);
    const depots: Depot[] = [], grades: Grade[] = [];
    for (const { got } of found) {
      if (depots.length === MOST) break;
      if (got.cells.some((k) => taken.has(k))) continue;
      for (const k of got.cells) taken.add(k);
      used.add(got.depot.edge);
      grades.push(...got.grades);
      const place = n.station!.name.replace(/ (Central|Station)$/, '');
      depots.push({ name: `${place}${depots.length ? ' No. 2' : ''} Depot`, ...got.depot });
    }
    if (depots.length) made.set(n.id, { ...n, hall: { ...n.hall!, depots, grades: [...(n.hall!.grades ?? []), ...grades] } });
  }
  return city.rail.nodes.map((n) => made.get(n.id) ?? n);
}
