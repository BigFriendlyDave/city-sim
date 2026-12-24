import { expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { RoadGraph } from '../../src/gen/roadgraph';
import { convexOverlap, dist, pointAtChainage, pointInPolygon, polylineLength, segIntersect } from '../../src/core/geom';
import { SpatialGrid } from '../../src/core/spatial';
import type { OpenSpace, Plot } from '../../src/model/types';
import { hashNumbers } from '../../src/core/hash';
import type { Vec2 } from '../../src/core/geom';

/** Pipeline up to districts (terrain, water, centre, grid, main roads, motorways, rail, districts). */
export function buildToDistricts(seed: number, size: number) {
  const p = runPipeline(seed, { size, until: 'districts' }) as Required<Pipeline>;
  return {
    seed, size, t: p.t, w: p.w, g: p.g, main: p.main, motor: p.motor, motorRoutes: p.motorRoutes, rail: p.rail,
    centre: p.centre, gridAngle: p.gridAngle, gridPolygon: p.gridPolygon, districts: p.districts, districtAt: p.districtAt,
  };
}

/** Pipeline up to local streets (adds local/lane edges to g in place). */
export function buildToStreets(seed: number, size: number) {
  /** Geometry of the edges that existed before the local-streets stage (ids change in that stage). */
  let preEdges: { cls: string; bridge: boolean; pts: Vec2[] }[] = [];
  const p = runPipeline(seed, {
    size, until: 'local',
    before: (stage, q) => {
      if (stage === 'local') preEdges = q.g!.edges.map((e) => ({ cls: e.cls, bridge: e.bridge, pts: e.pts.map((v) => ({ x: v.x, y: v.y })) }));
    },
  }) as Required<Pipeline>;
  return { ...pipelineFields(p), preEdges, underpasses: p.underpasses };
}

function pipelineFields(p: Required<Pipeline>) {
  return {
    seed: p.seed, size: p.size, t: p.t, w: p.w, g: p.g, main: p.main, motor: p.motor, motorRoutes: p.motorRoutes, rail: p.rail,
    centre: p.centre, gridAngle: p.gridAngle, gridPolygon: p.gridPolygon, districts: p.districts, districtAt: p.districtAt,
  };
}

/** Pipeline up to named streets: assembles streets, names districts, stations and streets (edges relabelled). */
export function buildToNames(seed: number, size: number) {
  let preEdges: { cls: string; bridge: boolean; pts: Vec2[] }[] = [];
  const p = runPipeline(seed, {
    size, until: 'names',
    before: (stage, q) => {
      if (stage === 'local') preEdges = q.g!.edges.map((e) => ({ cls: e.cls, bridge: e.bridge, pts: e.pts.map((v) => ({ x: v.x, y: v.y })) }));
    },
  }) as Required<Pipeline>;
  return { ...pipelineFields(p), preEdges, underpasses: p.underpasses, streets: p.streets, landmarks: p.landmarks, universities: p.universities };
}

/** Pipeline up to plots (temporary plot ids). */
export function buildToPlots(seed: number, size: number) {
  const p = runPipeline(seed, { size, until: 'plots' }) as Required<Pipeline>;
  return { ...pipelineFields(p), underpasses: p.underpasses, streets: p.streets, landmarks: p.landmarks, plots: p.plots, openSpaces: p.openSpaces, shopping: p.shopping };
}

/** Order-sensitive digest of a road graph (node positions, edge ends, attributes and geometry). */
export function graphHash(g: RoadGraph): number {
  const a: number[] = [g.nodes.length, g.edges.length];
  for (const n of g.nodes) a.push(n.x, n.y);
  for (const e of g.edges) {
    a.push(e.a, e.b, e.width, e.bridge ? 1 : 0, ['motorway', 'main', 'local', 'lane', 'footpath'].indexOf(e.cls), e.pts.length);
    for (const p of e.pts) a.push(p.x, p.y);
  }
  return hashNumbers(a);
}

/** Every edge's pts start/end exactly on its nodes, ids equal indices, adjacency agrees with degree. */
export function checkConsistent(g: RoadGraph): void {
  const inc = new Int32Array(g.nodes.length);
  const bad: string[] = [];
  g.edges.forEach((e, i) => {
    if (e.id !== i) bad.push(`edge ${i} id ${e.id}`);
    const a = g.nodes[e.a], b = g.nodes[e.b];
    if (!a || !b) { bad.push(`edge ${i} missing node`); return; }
    const p = e.pts[0], q = e.pts[e.pts.length - 1];
    if (p.x !== a.x || p.y !== a.y || q.x !== b.x || q.y !== b.y) bad.push(`edge ${i} ends off nodes`);
    inc[e.a]++; inc[e.b]++;
  });
  g.nodes.forEach((n, i) => {
    if (n.id !== i) bad.push(`node ${i} id ${n.id}`);
    if (g.degree(i) !== inc[i]) bad.push(`node ${i} degree ${g.degree(i)} != ${inc[i]}`);
  });
  expect(bad).toEqual([]);
}

/**
 * A crossing that is legal without a shared node: a motorway bridge piece over a non-motorway
 * edge (grade separation, see RoadGraph addPolyline gradeSeparated).
 */
export function gradeSeparated(A: { cls: string; bridge: boolean }, B: { cls: string; bridge: boolean }): boolean {
  return (A.cls === 'motorway' && A.bridge && B.cls !== 'motorway') || (B.cls === 'motorway' && B.bridge && A.cls !== 'motorway');
}

/**
 * After local streets: every local/lane edge keeps >= 12 m (centreline to centreline) from every
 * motorway edge, except within 45 m of a recorded underpass point, and each underpass point is a
 * real crossing of a local edge under a motorway bridge piece. So the blanket legality in
 * gradeSeparated() is only ever used by main roads and these explicit underpasses.
 */
export function checkMotorwayClearance(g: RoadGraph, underpasses: Vec2[]): void {
  const bad: string[] = [];
  for (const u of underpasses) {
    let ok = false;
    for (const id of new Set(g.edgeIndex.query({ minX: u.x - 2, minY: u.y - 2, maxX: u.x + 2, maxY: u.y + 2 }))) {
      const M = g.edges[id];
      if (g.isRemoved(id) || M.cls !== 'motorway' || !M.bridge) continue;
      for (const jd of new Set(g.edgeIndex.query({ minX: u.x - 2, minY: u.y - 2, maxX: u.x + 2, maxY: u.y + 2 }))) {
        const S = g.edges[jd];
        if (g.isRemoved(jd) || S.cls !== 'local') continue;
        for (let i = 1; i < M.pts.length && !ok; i++) {
          for (let j = 1; j < S.pts.length && !ok; j++) {
            const r = segIntersect(M.pts[i - 1], M.pts[i], S.pts[j - 1], S.pts[j]);
            if (r && dist(r.pt, u) < 1) ok = true;
          }
        }
      }
    }
    if (!ok) bad.push(`underpass ${u.x.toFixed(0)},${u.y.toFixed(0)} is not a local edge under a motorway bridge`);
  }
  for (const e of g.edges) {
    if ((e.cls !== 'local' && e.cls !== 'lane') || g.isRemoved(e.id)) continue;
    const L = polylineLength(e.pts);
    const n = Math.max(1, Math.ceil(L / 2));
    for (let i = 0; i <= n; i++) {
      const p = pointAtChainage(e.pts, (L * i) / n).pt;
      if (underpasses.some((u) => dist(u, p) < 45)) continue;
      let near = false;
      for (const id of new Set(g.edgeIndex.query({ minX: p.x - 12, minY: p.y - 12, maxX: p.x + 12, maxY: p.y + 12 }))) {
        const M = g.edges[id];
        if (g.isRemoved(id) || M.cls !== 'motorway') continue;
        for (let k = 1; k < M.pts.length && !near; k++) if (segDistance(p, M.pts[k - 1], M.pts[k]) < 12) near = true;
        if (near) break;
      }
      if (near) { bad.push(`${e.cls} edge ${e.id} within 12 m of a motorway at ${p.x.toFixed(0)},${p.y.toFixed(0)}`); break; }
    }
  }
  expect(bad.slice(0, 5)).toEqual([]);
}

function segDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}

/** Proper crossings between edges (both segments cut by more than 1 cm on each side), grade-separated ones excepted. */
export function improperCrossings(g: RoadGraph): string[] {
  const side = (p: Vec2, q: Vec2, r: Vec2): number => ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) / dist(p, q);
  const out: string[] = [];
  for (const A of g.edges) {
    for (let a = 1; a < A.pts.length; a++) {
      const p = A.pts[a - 1], q = A.pts[a];
      if (dist(p, q) === 0) continue;
      const box = { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) };
      for (const j of new Set(g.edgeIndex.query(box))) {
        if (j <= A.id) continue;
        const B = g.edges[j];
        if (gradeSeparated(A, B)) continue;
        for (let b = 1; b < B.pts.length; b++) {
          const u = B.pts[b - 1], v = B.pts[b];
          if (dist(u, v) === 0) continue;
          const d1 = side(p, q, u), d2 = side(p, q, v), d3 = side(u, v, p), d4 = side(u, v, q);
          if (d1 * d2 < 0 && d3 * d4 < 0 && Math.min(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4)) > 0.01) {
            out.push(`${A.id}x${j}`);
          }
        }
      }
    }
  }
  return out;
}

/** No improper crossings (1 cm tolerance), no edge under 1 m, no node pair under 1 m. */
export function checkPlanar(g: RoadGraph): void {
  expect(improperCrossings(g)).toEqual([]);
  expect(g.edges.filter((e) => polylineLength(e.pts) < 1).map((e) => e.id)).toEqual([]);
  const byX = g.nodes.slice().sort((a, b) => a.x - b.x || a.id - b.id);
  const close: string[] = [];
  for (let i = 0; i < byX.length; i++) {
    for (let j = i + 1; j < byX.length && byX[j].x - byX[i].x < 1; j++) {
      if (dist(byX[i], byX[j]) < 1) close.push(`${byX[i].id}~${byX[j].id}`);
    }
  }
  expect(close).toEqual([]);
}

// ---------------------------------------------------------------- plot invariants (shared by plots and campus tests)

/** Points covering a quad on a lattice of at most `step` metres, boundary included. */
export function quadSamples(q: Vec2[], step: number): Vec2[] {
  const nu = Math.max(1, Math.ceil(dist(q[0], q[1]) / step)), nv = Math.max(1, Math.ceil(dist(q[1], q[2]) / step));
  const out: Vec2[] = [];
  for (let a = 0; a <= nu; a++) {
    for (let b = 0; b <= nv; b++) {
      const fa = a / nu, fb = b / nv;
      const x0 = q[0].x + (q[1].x - q[0].x) * fa, y0 = q[0].y + (q[1].y - q[0].y) * fa;
      const x1 = q[3].x + (q[2].x - q[3].x) * fa, y1 = q[3].y + (q[2].y - q[3].y) * fa;
      out.push({ x: x0 + (x1 - x0) * fb, y: y0 + (y1 - y0) * fb });
    }
  }
  return out;
}

const plotBox = (p: Plot) => {
  const xs = p.footprint.map((v) => v.x), ys = p.footprint.map((v) => v.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};

/** Pairs of plots whose footprints overlap. */
export function plotOverlaps(plots: Plot[], size: number): string[] {
  const grid = new SpatialGrid<number>(size, 30);
  const bad: string[] = [];
  plots.forEach((p, i) => {
    const box = plotBox(p);
    for (const j of grid.query(box)) if (convexOverlap(p.footprint, plots[j].footprint)) bad.push(`${p.id}~${plots[j].id}`);
    grid.insert(i, box);
  });
  return bad;
}

/** Plots meeting water, the rail corridor, a road corridor or an open space (`only` picks which plots to check). */
export function plotFootprintViolations(
  B: { g: RoadGraph; w: { isWater(x: number, y: number): boolean }; rail: { corridor(x: number, y: number): boolean }; openSpaces: OpenSpace[] },
  only: Plot[],
): string[] {
  const { g } = B;
  const bad: string[] = [];
  const spaces = B.openSpaces.map((o) => {
    const xs = o.polygon.map((v) => v.x), ys = o.polygon.map((v) => v.y);
    return { o, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });
  for (const p of only) {
    const pts = quadSamples(p.footprint, 1.5);
    if (pts.some((q) => B.w.isWater(q.x, q.y))) bad.push(`${p.id} water`);
    if (pts.some((q) => B.rail.corridor(q.x, q.y))) bad.push(`${p.id} rail`);
    const b0 = plotBox(p);
    const box = { minX: b0.minX - 13, maxX: b0.maxX + 13, minY: b0.minY - 13, maxY: b0.maxY + 13 };
    let road = false;
    for (const id of new Set(g.edgeIndex.query(box))) {
      if (g.isRemoved(id)) continue;
      const e = g.edges[id];
      for (let i = 1; i < e.pts.length && !road; i++) {
        for (const q of pts) if (segDistance(q, e.pts[i - 1], e.pts[i]) < e.width / 2 - 1e-6) { road = true; break; }
      }
      if (road) break;
    }
    if (road) bad.push(`${p.id} road`);
    for (const sp of spaces) {
      if (box.maxX < sp.minX || box.minX > sp.maxX || box.maxY < sp.minY || box.minY > sp.maxY) continue;
      if (pts.some((q) => pointInPolygon(q, sp.o.polygon)) || sp.o.polygon.some((v) => pointInPolygon(v, p.footprint))) bad.push(`${p.id} open ${sp.o.id}`);
    }
  }
  return bad;
}

/** Plots on one street side sharing frontage chainage (stations stand free and are left out, as is an underground
 * entrance building unless its door is by the other plot's front). */
export function plotChainageOverlaps(plots: Plot[]): string[] {
  const bad: string[] = [];
  const bySide = new Map<string, Plot[]>();
  for (const p of plots) {
    if (p.type === 'station' || p.type === 'underground_entrance') continue;
    const k = `${p.streetId}|${p.side}`;
    const l = bySide.get(k);
    if (l) l.push(p); else bySide.set(k, [p]);
  }
  for (const e of plots) {
    if (e.type !== 'underground_entrance') continue;
    for (const p of bySide.get(`${e.streetId}|${e.side}`) ?? []) {
      if (p.s0 >= e.s1 - 1e-6 || p.s1 <= e.s0 + 1e-6) continue;
      if (segDistance(e.entrance!.door, p.footprint[0], p.footprint[1]) < 20) bad.push(`${e.id} on the frontage of ${p.id}`);
    }
  }
  for (const [k, list] of bySide) {
    const l = list.sort((a, b) => a.s0 - b.s0 || a.s1 - b.s1);
    for (let i = 1; i < l.length; i++) {
      if (l[i].s0 < l[i - 1].s1 - 1e-6) bad.push(`${k} ${l[i - 1].id}[${l[i - 1].s0.toFixed(1)},${l[i - 1].s1.toFixed(1)}] ${l[i].id}[${l[i].s0.toFixed(1)},${l[i].s1.toFixed(1)}]`);
    }
  }
  return bad;
}
