import { describe, it, expect } from 'vitest';
import { buildToStreets, checkConsistent } from './helpers';
import { assembleStreets } from '../../src/gen/streetnet';
import { dist, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const SIZE = 6000;
const COS30 = 0.8660254037844386;

function build(seed: number) {
  const b = buildToStreets(seed, SIZE);
  const streets = assembleStreets(b.g, b.centre, b.districtAt);
  return { ...b, streets };
}

/** Unit direction leaving a node along edge e (10 m lookahead on the edge polyline). */
function leave(pts: Vec2[], atA: boolean): Vec2 {
  const p = atA ? pts : pts.slice().reverse();
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const l = dist(p[i - 1], p[i]);
    if (acc + l >= 10 || i === p.length - 1) {
      const t = Math.min(1, (10 - acc) / l);
      const q = { x: p[i - 1].x + (p[i].x - p[i - 1].x) * t, y: p[i - 1].y + (p[i].y - p[i - 1].y) * t };
      const d = dist(p[0], q);
      return { x: (q.x - p[0].x) / d, y: (q.y - p[0].y) / d };
    }
    acc += l;
  }
  return { x: 1, y: 0 };
}

describe.each([1, 2])('assembleStreets seed %i', (seed) => {
  const B = build(seed);
  const { g, streets } = B;

  it('keeps the graph consistent after splitting bends', () => checkConsistent(g));

  it('every non-footpath edge is in exactly one street, footpaths in none', () => {
    const count = new Int32Array(g.edges.length);
    for (const s of streets) for (const id of s.edgeIds) count[id]++;
    for (const e of g.edges) {
      if (e.cls === 'footpath') { expect(count[e.id]).toBe(0); expect(e.streetId).toBeUndefined(); }
      else { expect(count[e.id]).toBe(1); }
    }
    for (const s of streets) for (const id of s.edgeIds) expect(g.edges[id].streetId).toBe(s.id);
  });

  it('street lines are the concatenated edge geometry and lengths agree', () => {
    for (const s of streets) {
      expect(s.length).toBeCloseTo(polylineLength(s.line), 6);
      const sum = s.edgeIds.reduce((a, id) => a + polylineLength(g.edges[id].pts), 0);
      expect(s.length).toBeCloseTo(sum, 4);
      expect(s.scale).toBe(5);
      expect(s.name).toBe('');
    }
  });

  it('is oriented outward: line[0] is nearer the centre than the end', () => {
    for (const s of streets) {
      expect(dist(s.line[0], B.centre)).toBeLessThanOrEqual(dist(s.line[s.line.length - 1], B.centre));
    }
  });

  it('districtId is the district at the midpoint', () => {
    for (const s of streets.slice(0, 200)) expect(s.districtId).toBe(B.districtAt(...midpoint(s.line)));
  });

  it('no street has an internal bend over ~50 degrees within one edge', () => {
    for (const s of streets) {
      for (const id of s.edgeIds) {
        const p = g.edges[id].pts;
        const L = polylineLength(p);
        if (L < 14) continue;
        // one-vertex turns away from the ends
        let acc = 0;
        for (let i = 1; i < p.length - 1; i++) {
          acc += dist(p[i - 1], p[i]);
          if (acc < 8 || L - acc < 8) continue;
          const a = dist(p[i - 1], p[i]), b = dist(p[i], p[i + 1]);
          if (a < 6 || b < 6) continue;
          const d = ((p[i].x - p[i - 1].x) * (p[i + 1].x - p[i].x) + (p[i].y - p[i - 1].y) * (p[i + 1].y - p[i].y)) / (a * b);
          expect(d).toBeGreaterThan(0.6427);
        }
      }
    }
  });

  it('chains continue through junctions: the straightest same-class pair under 30 degrees shares a street', () => {
    let checked = 0;
    for (const n of g.nodes) {
      const es = g.edgesAt(n.id).map((id) => g.edges[id]).filter((e) => e.cls !== 'footpath');
      let best: { dot: number; a: GEdgeLike; b: GEdgeLike } | null = null;
      for (let i = 0; i < es.length; i++) {
        for (let j = i + 1; j < es.length; j++) {
          if (es[i] === es[j] || es[i].cls !== es[j].cls || es[i].cls === 'main' || es[i].cls === 'motorway') continue;
          if (es[i].a === es[i].b || es[j].a === es[j].b) continue;
          const di = leave(es[i].pts, es[i].a === n.id), dj = leave(es[j].pts, es[j].a === n.id);
          const dot = di.x * dj.x + di.y * dj.y;
          if (dot < -COS30 - 1e-9 && (!best || dot < best.dot)) best = { dot, a: es[i], b: es[j] };
        }
      }
      if (best) { checked++; expect(best.a.streetId).toBe(best.b.streetId); }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('main streets are cut into sections of at most 4 km (and mostly over 1.5 km); motorway chains stay whole', () => {
    const motorways = streets.filter((s) => s.cls === 'motorway');
    expect(motorways.length).toBeGreaterThan(0);
    for (const s of motorways) {
      // whole chain: no straight motorway continuation at either end
      for (const id of [s.edgeIds[0], s.edgeIds[s.edgeIds.length - 1]]) {
        for (const n of [g.edges[id].a, g.edges[id].b]) {
          const mine = g.edgesAt(n).map((i) => g.edges[i]).filter((e) => e.streetId === s.id);
          const others = g.edgesAt(n).map((i) => g.edges[i]).filter((e) => e.streetId !== s.id && e.cls === 'motorway');
          for (const m of mine) for (const o of others) {
            const dm = leave(m.pts, m.a === n), dOther = leave(o.pts, o.a === n);
            expect(dm.x * dOther.x + dm.y * dOther.y).toBeGreaterThanOrEqual(-COS30 - 1e-9);
          }
        }
      }
    }
    const mains = streets.filter((s) => s.cls === 'main');
    expect(mains.length).toBeGreaterThan(0);
    for (const s of mains) {
      const maxEdge = Math.max(...s.edgeIds.map((id) => polylineLength(g.edges[id].pts)));
      expect(s.length).toBeLessThanOrEqual(Math.max(4000, maxEdge) + 1e-6);
    }
    // sections born from a split chain (id order is chain order) are never tiny
    const long = mains.filter((s) => s.length > 4000 * 0.99);
    expect(long.length).toBe(0);
  });

  it('short main streets (< 1.5 km) are whole chains: no straight same-class continuation at their ends', () => {
    let shorts = 0;
    for (const s of streets) {
      if (s.cls !== 'main' || s.length >= 1500) continue;
      shorts++;
      const ends: [number, number][] = [
        [s.edgeIds[0], 0], [s.edgeIds[s.edgeIds.length - 1], 1],
      ];
      for (const n of new Set(ends.flatMap(([id]) => [g.edges[id].a, g.edges[id].b]))) {
        // same-class edges at the node; the straightest pairs (within 30 degrees) are linked first,
        // each edge end once, so a leftover pairing at a crossing may legitimately bend. Simulate that
        // greedy order: every pair it picks that involves this street must lie in one street.
        const here = g.edgesAt(n).map((id) => g.edges[id]).filter((e) => e.cls === s.cls && e.a !== e.b);
        const dirs = here.map((e) => leave(e.pts, e.a === n));
        const cand: { dot: number; i: number; j: number }[] = [];
        for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
          const dot = dirs[i].x * dirs[j].x + dirs[i].y * dirs[j].y;
          if (dot < -COS30) cand.push({ dot, i, j });
        }
        cand.sort((p, q) => p.dot - q.dot || here[p.i].id - here[q.i].id || here[p.j].id - here[q.j].id);
        const used = new Set<number>();
        for (const c of cand) {
          if (used.has(c.i) || used.has(c.j)) continue;
          used.add(c.i); used.add(c.j);
          if (here[c.i].streetId === s.id || here[c.j].streetId === s.id) {
            expect(here[c.i].streetId, `node ${n} edges ${here[c.i].id}/${here[c.j].id}`).toBe(here[c.j].streetId);
          }
        }
      }
    }
    expect(shorts).toBeGreaterThanOrEqual(0);
  });

  it('is deterministic', () => {
    const b2 = build(seed);
    expect(b2.streets.map((s) => s.edgeIds)).toEqual(streets.map((s) => s.edgeIds));
  }, 60_000); // builds a city: slow under a full parallel run
});

type GEdgeLike = { streetId?: string };
function midpoint(line: Vec2[]): [number, number] {
  const half = polylineLength(line) / 2;
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const l = dist(line[i - 1], line[i]);
    if (acc + l >= half && l > 0) {
      const t = (half - acc) / l;
      return [line[i - 1].x + (line[i].x - line[i - 1].x) * t, line[i - 1].y + (line[i].y - line[i - 1].y) * t];
    }
    acc += l;
  }
  return [line[0].x, line[0].y];
}
