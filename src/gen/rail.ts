import { makeRng, deriveSeed } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, norm, pointAtChainage, segIntersect, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { dryBoundaryPoint, rayExitSquare, traceRadial } from './mainroads';
import { SpatialGrid } from '../core/spatial';
import { cumulative, pointAt, slice } from './roadgraph';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import type { RailEdge, RailNode, Terrain } from '../model/types';

const DEG = 3.141592653589793 / 180;
/** Railways hate gradients: grade cost multiplier against the road march. */
const GRADE_W = 3;
/** River-hugging lines are pulled to within this distance of the river centreline (m): the meander belt, so they follow the valley and not each bend. */
const VALLEY_BAND = 900;
const VALLEY_PULL = 0.01;
/** Formation half-width (m), and the wider throats at termini and stations. */
const CORRIDOR_R = 12;
const TERMINUS_R = 24;
/** Wet-terminus fallback: step along the ring (m) and dry margin either side of the station (m). */
const TERM_STEP = 10;
const TERM_DRY = 30;
const STATION_R = 18;
/** Road bridge over rail: abutment each side beyond the formation, and the overall cap (m). */
const ABUTMENT = 10;
const BRIDGE_MAX = 80;
const CELL = 5;
/** Raster cells are tested by centre, so inflate by the half cell diagonal. */
const CELL_SLACK = 3.6;
/** Termini and the link ring sit this far outside the grid outline (m). */
const RING_OFFSET = 30;
const RING_CUT = 80;
const STATION_MIN = 1000, STATION_MAX = 2200, STATION_IDEAL = 1600;
const WET_STEP = 4;
/** Bridge abutments: wet runs grow by this many samples each side; dry gaps shorter than MERGE_GAP join. */
const WET_GROW = 3;
const MERGE_GAP = 40;
/** Stations keep this far from a bridge (m). */
const STATION_CLEAR = 15;
const MIN_PIECE = 2;

type IsWater = (x: number, y: number) => boolean;

/** Wet runs along a polyline as chainage intervals, grown for abutments and with short dry gaps merged. */
function wetRuns(pts: Vec2[], cum: number[], isWater: IsWater): [number, number][] {
  const L = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(L / WET_STEP));
  const wet: boolean[] = [];
  for (let i = 0; i <= n; i++) {
    const p = pointAt(pts, cum, (L * i) / n);
    wet.push(isWater(p.x, p.y));
  }
  const grown = wet.map((_, i) => {
    for (let k = Math.max(0, i - WET_GROW); k <= Math.min(n, i + WET_GROW); k++) if (wet[k]) return true;
    return false;
  });
  const runs: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    if (!grown[i]) continue;
    const s = (L * i) / n;
    const last = runs[runs.length - 1];
    if (last && s - last[1] <= (L / n) * 1.5 + MERGE_GAP) last[1] = s;
    else runs.push([s, s]);
  }
  return runs;
}

/**
 * Chainages of stations along a line of length L, both ends included. Uniform spacing near
 * STATION_IDEAL, stations on bridges slid off them, tried for several counts until every
 * spacing is within STATION_MIN..STATION_MAX.
 */
function stationChainages(L: number, runs: [number, number][]): number[] {
  const nMin = Math.max(1, Math.ceil(L / STATION_MAX));
  const nMax = Math.max(nMin, Math.floor(L / STATION_MIN));
  const ideal = Math.min(nMax, Math.max(nMin, Math.round(L / STATION_IDEAL)));
  const counts: number[] = [];
  for (let d = 0; d <= nMax - nMin; d++) {
    if (ideal - d >= nMin) counts.push(ideal - d);
    if (d > 0 && ideal + d <= nMax) counts.push(ideal + d);
  }
  let fallback: number[] | null = null;
  for (const n of counts) {
    const s: number[] = [0];
    for (let i = 1; i < n; i++) {
      let c = (L * i) / n;
      for (const [a, b] of runs) {
        if (c >= a - STATION_CLEAR && c <= b + STATION_CLEAR) c = c - a < b - c ? a - STATION_CLEAR : b + STATION_CLEAR;
      }
      s.push(c);
    }
    s.push(L);
    fallback ??= s;
    let ok = true;
    for (let i = 1; i < s.length && ok; i++) ok = s[i] - s[i - 1] >= STATION_MIN && s[i] - s[i - 1] <= STATION_MAX;
    if (ok) return s;
  }
  return fallback ?? [0, L];
}

/** The closed link ring just outside the grid: outline offset outwards, corners chamfered. */
interface Ring { pts: Vec2[]; cum: number[]; total: number; u: Vec2; v: Vec2 }

function makeRing(gridPolygon: Vec2[], k: number): Ring {
  const u = norm({ x: gridPolygon[1].x - gridPolygon[0].x, y: gridPolygon[1].y - gridPolygon[0].y });
  const v = norm({ x: gridPolygon[3].x - gridPolygon[0].x, y: gridPolygon[3].y - gridPolygon[0].y });
  // outline corners: p0 (-u,-v), p1 (+u,-v), p2 (+u,+v), p3 (-u,+v)
  const sx = [-1, 1, 1, -1], sy = [-1, -1, 1, 1];
  const r = gridPolygon.map((p, i) => ({
    x: p.x + (u.x * sx[i] + v.x * sy[i]) * RING_OFFSET, y: p.y + (u.y * sx[i] + v.y * sy[i]) * RING_OFFSET,
  }));
  const pts: Vec2[] = [];
  for (let i = 0; i < 4; i++) {
    const a = r[i], b = r[(i + 1) % 4];
    const d = norm({ x: b.x - a.x, y: b.y - a.y });
    const cut = Math.min(RING_CUT * k, dist(a, b) * 0.15);
    pts.push({ x: a.x + d.x * cut, y: a.y + d.y * cut }, { x: b.x - d.x * cut, y: b.y - d.y * cut });
  }
  const closed = pts.concat([pts[0]]);
  const cum = cumulative(closed);
  return { pts: closed, cum, total: cum[cum.length - 1], u, v };
}

const ringAt = (ring: Ring, s: number): Vec2 => pointAt(ring.pts, ring.cum, ((s % ring.total) + ring.total) % ring.total);

/** Polyline along the ring from chainage s0 forward (increasing) to s1. */
function ringArc(ring: Ring, s0: number, s1: number): Vec2[] {
  const T = ring.total;
  const e = s1 >= s0 ? s1 : s1 + T;
  const out: Vec2[] = [ringAt(ring, s0)];
  for (let lap = 0; lap < 2; lap++) {
    for (let i = 0; i < ring.pts.length - 1; i++) {
      const c = ring.cum[i] + lap * T;
      if (c > s0 + 1e-6 && c < e - 1e-6) out.push(ring.pts[i]);
    }
  }
  out.push(ringAt(ring, e));
  return out;
}

interface Terminus { id: number; s: number; pt: Vec2; r: number }
interface Route { pts: Vec2[]; from: number; to: number | null }

/**
 * Railways: 2-3 termini on a link ring just outside the centre grid, 3-6 lines marched out to the
 * city boundary (steep-grade averse, the river lines pulled into the valley, one crossing the
 * river on a bridge), links between the termini, stations 1.0-2.2 km apart, and road bridges only where a road crosses the track.
 */
export function buildRail(
  seed: number, t: Terrain, water: Water, centre: Vec2, gridPolygon: Vec2[], roads: RoadGraph,
): { nodes: RailNode[]; edges: RailEdge[]; corridor(x: number, y: number): boolean } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'rail'));
  const isWater = water.isWater;
  const ring = makeRing(gridPolygon, k);
  const { u, v } = ring;
  const neg = (d: Vec2): Vec2 => ({ x: -d.x, y: -d.y });
  const rot = (d: Vec2, deg: number): Vec2 => {
    const c = dcos(deg * DEG), s = dsin(deg * DEG);
    return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };
  };

  // Termini at the middle of a main ring side (ring pts 2i..2i+1), slid along it to dry ground.
  const termAt = (side: number): Terminus => {
    const s0 = ring.cum[2 * side], len = ring.cum[2 * side + 1] - s0;
    let pt = ringAt(ring, s0 + len / 2), s = s0 + len / 2;
    for (let j = 0; j <= 12; j++) {
      const f = 0.5 + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * 0.03;
      s = s0 + len * f;
      pt = ringAt(ring, s);
      if (!isWater(pt.x, pt.y)) return { id: -1, s, pt, r: TERMINUS_R };
    }
    // Still wet (small cities, where the river fills a whole ring side): the nearest dry point
    // anywhere on the ring, with a margin either side so the station is not on the bank's lip.
    const mid = s0 + len / 2;
    const dry = (c: number): boolean => {
      for (const o of [-TERM_DRY, 0, TERM_DRY]) { const q = ringAt(ring, c + o); if (isWater(q.x, q.y)) return false; }
      return true;
    };
    for (let o = TERM_STEP; o <= ring.total / 2; o += TERM_STEP) {
      for (const c of [mid + o, mid - o]) if (dry(c)) return { id: -1, s: ((c % ring.total) + ring.total) % ring.total, pt: ringAt(ring, c), r: TERMINUS_R };
    }
    return { id: -1, s, pt, r: TERMINUS_R };
  };
  const tn = termAt(0), tsouth = termAt(2);
  const te = rng.chance(0.6) ? termAt(1) : null;
  const termini = [tn, tsouth, ...(te ? [te] : [])];

  // Lines: start terminus and outward direction; river lines are valley-attracted.
  const nodes: RailNode[] = [];
  const edges: RailEdge[] = [];
  const riverPull = (q: Vec2): number => VALLEY_PULL * Math.max(0, water.riverDist(q) - VALLEY_BAND * k);
  const lineSpecs: { from: Terminus; dir: Vec2; river: boolean }[] = [
    { from: tn, dir: neg(v), river: false },
    { from: tsouth, dir: neg(u), river: true },
    { from: tsouth, dir: v, river: false },
  ];
  if (te) lineSpecs.push({ from: te, dir: u, river: true });
  if (rng.chance(0.6)) lineSpecs.push({ from: tn, dir: rot(neg(v), rng.chance(0.5) ? 50 : -50), river: false });

  const routes: Route[] = [];
  for (const sp of lineSpecs) {
    const target = dryBoundaryPoint(rayExitSquare(centre, sp.dir, size), size, isWater);
    const raw = traceRadial(t, water, sp.from.pt, target, { gradeW: GRADE_W, extra: sp.river ? riverPull : undefined });
    routes.push({ pts: simplify(raw, 3), from: termini.indexOf(sp.from), to: null });
  }
  // Links round the ring on the side away from the river-hugging west line.
  if (te) {
    routes.push({ pts: ringArc(ring, tn.s, te.s), from: 0, to: 2 });
    routes.push({ pts: ringArc(ring, te.s, tsouth.s), from: 2, to: 1 });
  } else {
    routes.push({ pts: ringArc(ring, tn.s, tsouth.s), from: 0, to: 1 });
  }

  // Graph: termini first, then each route cut at stations and at bridge ends.
  termini.forEach((tm, i) => {
    tm.id = nodes.length;
    nodes.push({ id: tm.id, x: tm.pt.x, y: tm.pt.y, station: { name: `Station ${i + 1}`, terminus: true } });
  });
  let nStation = termini.length;
  for (const rt of routes) {
    const cum = cumulative(rt.pts);
    const L = cum[cum.length - 1];
    const runs = wetRuns(rt.pts, cum, isWater);
    const stn = stationChainages(L, runs);
    const cuts: { s: number; station: boolean }[] = [];
    for (let i = 1; i < stn.length - 1; i++) cuts.push({ s: stn[i], station: true });
    for (const [a, b] of runs) {
      if (a > 0) cuts.push({ s: a, station: false });
      if (b < L) cuts.push({ s: b, station: false });
    }
    cuts.sort((p, q) => p.s - q.s || Number(q.station) - Number(p.station));
    const brk: { s: number; station: boolean }[] = [{ s: 0, station: true }];
    for (const c of cuts) {
      const last = brk[brk.length - 1];
      if (c.s - last.s < MIN_PIECE || L - c.s < MIN_PIECE) continue;
      brk.push(c);
    }
    brk.push({ s: L, station: true });
    const nodeAt = (i: number): number => {
      if (i === 0) return termini[rt.from].id;
      if (i === brk.length - 1 && rt.to !== null) return termini[rt.to].id;
      const p = pointAt(rt.pts, cum, brk[i].s);
      const id = nodes.length;
      const node: RailNode = { id, x: p.x, y: p.y };
      if (brk[i].station) node.station = { name: `Station ${++nStation}`, terminus: false };
      nodes.push(node);
      return id;
    };
    let prev = nodeAt(0);
    for (let i = 1; i < brk.length; i++) {
      const cur = nodeAt(i);
      const mid = (brk[i - 1].s + brk[i].s) / 2;
      edges.push({
        id: edges.length, a: prev, b: cur,
        pts: slice(rt.pts, cum, brk[i - 1].s, brk[i].s, pointAt(rt.pts, cum, brk[i - 1].s), pointAt(rt.pts, cum, brk[i].s)),
        bridge: runs.some(([a, b]) => mid >= a && mid <= b),
      });
      prev = cur;
    }
  }

  // Corridor raster: formation discs along every edge, wider throats at termini and stations.
  const n = Math.ceil(size / CELL);
  const mask = new Uint8Array(n * n);
  const stamp = (cx: number, cy: number, r: number): void => {
    const rr = r + CELL_SLACK, r2 = rr * rr;
    const i0 = Math.max(0, Math.floor((cx - rr) / CELL)), i1 = Math.min(n - 1, Math.floor((cx + rr) / CELL));
    const j0 = Math.max(0, Math.floor((cy - rr) / CELL)), j1 = Math.min(n - 1, Math.floor((cy + rr) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * CELL - cx, dy = (j + 0.5) * CELL - cy;
        if (dx * dx + dy * dy <= r2) mask[j * n + i] = 1;
      }
    }
  };
  for (const e of edges) {
    const cum = cumulative(e.pts);
    const L = cum[cum.length - 1];
    const m = Math.max(1, Math.ceil(L / CELL));
    for (let i = 0; i <= m; i++) {
      const p = pointAtChainage(e.pts, (L * i) / m).pt;
      stamp(p.x, p.y, CORRIDOR_R);
    }
  }
  for (const nd of nodes) if (nd.station) stamp(nd.x, nd.y, nd.station.terminus ? TERMINUS_R : STATION_R);
  const corridor = (x: number, y: number): boolean => {
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    return i >= 0 && j >= 0 && i < n && j < n && mask[j * n + i] === 1;
  };

  // Bridges only where a road really crosses a rail edge: centred on the crossing, formation width
  // over sin(angle) plus abutments, capped.
  const railIndex = new SpatialGrid<{ a: Vec2; b: Vec2 }>(size, 100);
  for (const e of edges) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      railIndex.insert({ a, b }, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    }
  }
  roads.markSpans((pts, cum) => {
    const spans: [number, number][] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const l = cum[i] - cum[i - 1];
      if (l === 0) continue;
      for (const r of railIndex.query({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) })) {
        const hit = segIntersect(a, b, r.a, r.b);
        if (!hit) continue;
        const sin = Math.abs((b.x - a.x) * (r.b.y - r.a.y) - (b.y - a.y) * (r.b.x - r.a.x)) / (l * dist(r.a, r.b));
        const half = Math.min(BRIDGE_MAX / 2, (2 * CORRIDOR_R) / Math.max(sin, 0.01) / 2 + ABUTMENT);
        const s = cum[i - 1] + l * hit.t;
        spans.push([s - half, s + half]);
      }
    }
    return spans;
  });
  return { nodes, edges, corridor };
}
