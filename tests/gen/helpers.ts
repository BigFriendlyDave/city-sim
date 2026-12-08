import { expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { RoadGraph } from '../../src/gen/roadgraph';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads } from '../../src/gen/mainroads';
import { buildMotorways } from '../../src/gen/motorways';
import { buildRail } from '../../src/gen/rail';
import { buildDistricts } from '../../src/gen/districts';
import { buildLocalStreets } from '../../src/gen/streets';
import { assembleStreets } from '../../src/gen/streetnet';
import { nameDistricts, nameStations, nameStreets } from '../../src/gen/names';
import type { Landmark } from '../../src/gen/names';
import { buildPlots } from '../../src/gen/plots';
import { dist, pointAtChainage, polylineLength, segIntersect } from '../../src/core/geom';
import { hashNumbers } from '../../src/core/hash';
import type { Vec2 } from '../../src/core/geom';

/** Pipeline up to districts (terrain, water, centre, grid, main roads, motorways, rail, districts). */
export function buildToDistricts(seed: number, size: number) {
  const t = generateTerrain(seed, size);
  const w = generateWater(seed, t);
  const { centre, gridAngle, gridPolygon } = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, centre, gridAngle, g, w.isWater);
  const main = buildMainRoads(seed, t, w, centre, g, gridPolygon);
  const motor = buildMotorways(seed, t, w, centre, gridPolygon, g);
  const rail = buildRail(seed, t, w, centre, gridPolygon, g);
  /** Motorway routes (inner first) as edge ids valid until local streets compact the graph. */
  const motorRoutes = motor.routes.map((ids) => g.lineage(ids));
  const d = buildDistricts(seed, t, w, g, rail, centre, gridPolygon);
  return { seed, size, t, w, g, main, motor, motorRoutes, rail, centre, gridAngle, gridPolygon, districts: d.districts, districtAt: d.districtAt };
}

/** Pipeline up to local streets (adds local/lane edges to g in place). */
export function buildToStreets(seed: number, size: number) {
  const b = buildToDistricts(seed, size);
  /** Geometry of the edges that existed before the local-streets stage (ids change in that stage). */
  const preEdges = b.g.edges.map((e) => ({ cls: e.cls, bridge: e.bridge, pts: e.pts.map((p) => ({ x: p.x, y: p.y })) }));
  const { underpasses } = buildLocalStreets(seed, b.t, b.districts, b.districtAt, b.w.isWater, b.rail.corridor, b.g);
  return { ...b, preEdges, underpasses };
}

/** Pipeline up to named streets: assembles streets, names districts, stations and streets (edges relabelled). */
export function buildToNames(seed: number, size: number) {
  const b = buildToStreets(seed, size);
  const streets = assembleStreets(b.g, b.centre, b.districtAt);
  nameDistricts(seed, b.districts);
  nameStations(b.rail.nodes, b.districts, b.districtAt);
  const landmarks: Landmark[] = [];
  for (const n of b.rail.nodes) if (n.station) landmarks.push({ kind: 'station', at: { x: n.x, y: n.y }, name: n.station.name });
  for (const wb of b.w.bodies) {
    if (wb.kind === 'canal' && wb.centreline.length) landmarks.push({ kind: 'canal', at: wb.centreline[Math.floor(wb.centreline.length / 2)], name: 'Canal' });
  }
  nameStreets(seed, streets, b.districts, b.t, landmarks, b.g);
  return { ...b, streets, landmarks };
}

/** Pipeline up to plots (temporary plot ids). */
export function buildToPlots(seed: number, size: number) {
  const b = buildToNames(seed, size);
  const res = buildPlots(seed, {
    size, terrain: b.t, roads: b.g, streets: b.streets, districts: b.districts, districtAt: b.districtAt,
    isWater: b.w.isWater, corridor: b.rail.corridor, rail: b.rail, centre: b.centre, gridAngle: b.gridAngle,
  });
  return { ...b, ...res };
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
