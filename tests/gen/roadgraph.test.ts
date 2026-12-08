import { describe, it, expect } from 'vitest';
import { RoadGraph } from '../../src/gen/roadgraph';
import { dist } from '../../src/core/geom';
import { makeRng } from '../../src/core/rng';
import type { Vec2 } from '../../src/core/geom';
import { checkConsistent, checkPlanar } from './helpers';

const P = (x: number, y: number): Vec2 => ({ x, y });

describe('RoadGraph', () => {
  it('two crossing polylines make a 4-way node at the intersection', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 500), P(900, 500)], 'main', 14);
    const ids = g.addPolyline([P(500, 100), P(500, 900)], 'main', 14);
    expect(ids.length).toBe(2);
    expect(g.edges.length).toBe(4);
    const x = g.nearestNode(P(500, 500), 1);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(g.degree(x)).toBe(4);
    checkConsistent(g);
  });

  it('crossing at a multi-vertex polyline vertex makes one node', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 500), P(500, 500), P(900, 520)], 'main', 14);
    g.addPolyline([P(500, 100), P(500, 900)], 'local', 9);
    expect(g.nodes.length).toBe(5);
    expect(g.degree(g.nearestNode(P(500, 500), 0.01))).toBe(4);
    checkConsistent(g);
  });

  it('snaps an endpoint 5 m from a node onto it', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    const n = g.nodes.length;
    g.addPolyline([P(303, 104), P(300, 400)], 'local', 9);
    expect(g.nodes.length).toBe(n + 1);
    expect(g.degree(g.nearestNode(P(300, 100), 0.01))).toBe(2);
    checkConsistent(g);
  });

  it('a T-junction endpoint on an edge interior splits that edge', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(500, 100)], 'local', 9);
    g.addPolyline([P(300, 400), P(300, 103)], 'local', 9);
    const t = g.nearestNode(P(300, 100), 0.01);
    expect(t).toBeGreaterThanOrEqual(0);
    expect(g.degree(t)).toBe(3);
    expect(g.edges.length).toBe(3);
    checkConsistent(g);
  });

  it('an existing dead end touched by a new line joins it', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(300, 100), P(300, 300)], 'local', 9);
    g.addPolyline([P(100, 300), P(500, 300)], 'local', 9);
    expect(g.degree(g.nearestNode(P(300, 300), 0.01))).toBe(3);
    checkConsistent(g);
  });

  it('a line crossing several edges splits all of them; split ids keep the first piece', () => {
    const g = new RoadGraph(1000);
    const v: number[] = [];
    for (let x = 100; x <= 900; x += 100) v.push(...g.addPolyline([P(x, 100), P(x, 900)], 'local', 9));
    const firstPts = g.edges[v[0]].pts.map((p) => ({ ...p }));
    const h = g.addPolyline([P(50, 500), P(950, 500)], 'main', 14);
    expect(h.length).toBe(10);
    expect(g.edges[v[0]].pts[0]).toEqual(firstPts[0]);
    expect(g.edges[v[0]].pts[1].y).toBeCloseTo(500, 9);
    for (let x = 100; x <= 900; x += 100) expect(g.degree(g.nearestNode(P(x, 500), 0.01))).toBe(4);
    expect(g.componentOf(0).size).toBe(g.nodes.length);
    checkConsistent(g);
  });

  it('a crossing within a metre of another one still splits both crossed edges (repro 1)', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(500, 500), P(900, 510)], 'local', 9);
    g.addPolyline([P(500, 500), P(900, 490)], 'local', 9);
    g.addPolyline([P(501, 300), P(501, 700)], 'local', 9);
    checkPlanar(g);
    checkConsistent(g);
    expect(g.componentOf(0).size).toBe(g.nodes.length);
  });

  it('a line passing 0.7 m from a 3-way junction goes through it (repro 2)', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(500, 500), P(500, 300)], 'local', 9);
    g.addPolyline([P(500, 500), P(700, 500)], 'local', 9);
    g.addPolyline([P(500, 500), P(300, 700)], 'local', 9);
    g.addPolyline([P(300, 300.99), P(700, 700.99)], 'local', 9);
    checkPlanar(g);
    checkConsistent(g);
    expect(g.degree(g.nearestNode(P(500, 500), 0.01))).toBe(5);
  });

  it('stays planar with no sub-metre edges or node pairs after many random additions', () => {
    const g = new RoadGraph(2000);
    const rng = makeRng(42);
    for (let k = 0; k < 700; k++) {
      let pts: Vec2[];
      if (k % 5 === 4 && g.nodes.length) {
        // graze an existing node at 0.2-1.5 m
        const n = g.nodes[rng.int(0, g.nodes.length - 1)];
        const off = rng.range(0.2, 1.5), a = rng.range(0, 6.28);
        const c = { x: n.x + off * Math.cos(a), y: n.y + off * Math.sin(a) };
        const h = rng.range(0, 6.28), L = rng.range(40, 200);
        pts = [P(c.x - L * Math.cos(h), c.y - L * Math.sin(h)), P(c.x + L * Math.cos(h), c.y + L * Math.sin(h))];
      } else {
        const x = rng.range(200, 1800), y = rng.range(200, 1800), n = rng.int(1, 3);
        let h = rng.range(0, 6.28);
        pts = [P(x, y)];
        for (let i = 0; i < n; i++) {
          h += rng.range(-0.3, 0.3);
          const l = rng.range(30, 150);
          const p = pts[pts.length - 1];
          pts.push(P(p.x + l * Math.cos(h), p.y + l * Math.sin(h)));
        }
      }
      g.addPolyline(pts, 'local', 9, { snap: rng.chance(0.5) ? 12 : 3 });
    }
    expect(g.edges.length).toBeGreaterThan(1500);
    checkPlanar(g);
    checkConsistent(g);
  }, 20000);

  it('does not duplicate an identical edge', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    expect(g.addPolyline([P(100, 100), P(300, 100)], 'local', 9)).toEqual([]);
    expect(g.edges.length).toBe(1);
  });

  it('nearestNode respects maxDist and returns -1', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    expect(g.nearestNode(P(110, 100), 5)).toBe(-1);
    expect(g.nearestNode(P(110, 100), 15)).toBe(0);
  });

  it('componentOf separates disconnected pieces', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    g.addPolyline([P(100, 600), P(300, 600)], 'local', 9);
    expect(g.componentOf(0)).toEqual(new Set([0, 1]));
    expect(g.componentOf(2)).toEqual(new Set([2, 3]));
  });

  it('markCrossings marks exactly the inside piece of a barrier strip as a bridge', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(0, 50), P(200, 50)], 'main', 14);
    g.markCrossings((a, b) => { const m = (a.x + b.x) / 2; return m > 80 && m < 120; });
    expect(g.edges.length).toBe(3);
    const bridges = g.edges.filter((e) => e.bridge);
    expect(bridges.length).toBe(1);
    const br = bridges[0];
    const xs = [br.pts[0].x, br.pts[br.pts.length - 1].x].sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(80, 6);
    expect(xs[1]).toBeCloseTo(120, 6);
    expect(g.edges[0].bridge).toBe(false);
    expect(g.componentOf(0).size).toBe(4);
    checkConsistent(g);
    // idempotent: a second pass changes nothing
    g.markCrossings((a, b) => { const m = (a.x + b.x) / 2; return m > 80 && m < 120; });
    expect(g.edges.length).toBe(3);
  });

  it('markCrossings on a fully covered edge sets bridge without splitting', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(0, 50), P(100, 50)], 'main', 14);
    g.markCrossings(() => true);
    expect(g.edges.length).toBe(1);
    expect(g.edges[0].bridge).toBe(true);
  });

  it('edgeIndex finds edges, including split pieces', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 500), P(900, 500)], 'main', 14);
    g.addPolyline([P(500, 100), P(500, 900)], 'main', 14);
    const near = new Set(g.edgeIndex.query({ minX: 800, minY: 490, maxX: 810, maxY: 510 }));
    const target = g.edges.find((e) => e.pts.some((p) => p.x === 900))!;
    expect(near.has(target.id)).toBe(true);
  });

  it('lineage expands route edge ids through later splits', () => {
    const g = new RoadGraph(1000);
    const r = g.addPolyline([P(100, 500), P(900, 500)], 'main', 14);
    g.addPolyline([P(300, 100), P(300, 900)], 'local', 9);
    g.addPolyline([P(600, 100), P(600, 900)], 'local', 9);
    const all = g.lineage(r);
    expect(all.length).toBe(3);
    const len = all.reduce((s, id) => s + dist(g.edges[id].pts[0], g.edges[id].pts[g.edges[id].pts.length - 1]), 0);
    expect(len).toBeCloseTo(800, 6);
  });
  it('removeEdges tombstones edges until compact renumbers nodes and edges', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 500), P(900, 500)], 'main', 14);
    g.addPolyline([P(500, 100), P(500, 500)], 'local', 9);
    g.addPolyline([P(100, 800), P(300, 800)], 'local', 9);
    expect(g.edges.length).toBe(4);
    const stub = g.edges.find((e) => e.cls === 'local' && e.pts[0].y === 100)!.id;
    const lone = g.edges.find((e) => e.pts[0].y === 800)!.id;
    g.removeEdges([stub, lone]);
    expect(g.isRemoved(stub)).toBe(true);
    expect(g.nearestNode(P(500, 100), 1)).toBe(-1);
    expect(g.nearestNode(P(100, 800), 1)).toBe(-1);
    // a dead edge is not crossed or split by later additions
    g.addPolyline([P(400, 300), P(600, 300)], 'local', 9);
    expect(g.edges.length).toBe(5);
    const { nodeMap, edgeMap } = g.compact();
    expect(edgeMap[stub]).toBe(-1);
    expect(edgeMap[lone]).toBe(-1);
    expect(g.edges.length).toBe(3);
    expect(g.nodes.length).toBe(5);
    expect([...nodeMap].filter((v) => v >= 0).length).toBe(5);
    checkConsistent(g);
    checkPlanar(g);
    const near = new Set(g.edgeIndex.query({ minX: 450, minY: 290, maxX: 550, maxY: 310 }));
    expect([...near].every((id) => id < g.edges.length)).toBe(true);
    expect(g.nearestNode(P(600, 300), 1)).toBeGreaterThanOrEqual(0);
  });

  it('dissolveNode merges the two edges at a degree-2 node into one polyline', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    g.addPolyline([P(300, 100), P(300, 400)], 'local', 9);
    const mid = g.nearestNode(P(300, 100), 0.01);
    expect(g.degree(mid)).toBe(2);
    expect(g.dissolveNode(mid)).toBe(true);
    g.compact();
    expect(g.edges.length).toBe(1);
    expect(g.nodes.length).toBe(2);
    expect(g.edges[0].pts.length).toBe(3);
    checkConsistent(g);
    // different classes are not merged
    const h = new RoadGraph(1000);
    h.addPolyline([P(100, 100), P(300, 100)], 'local', 9);
    h.addPolyline([P(300, 100), P(300, 400)], 'main', 14);
    expect(h.dissolveNode(h.nearestNode(P(300, 100), 0.01))).toBe(false);
  });
});
