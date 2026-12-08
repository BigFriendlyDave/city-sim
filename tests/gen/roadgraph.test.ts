import { describe, it, expect } from 'vitest';
import { RoadGraph } from '../../src/gen/roadgraph';
import { dist } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const P = (x: number, y: number): Vec2 => ({ x, y });

/** Every edge's pts start/end exactly on its nodes, adjacency agrees with degree. */
function checkConsistent(g: RoadGraph): void {
  g.edges.forEach((e, i) => {
    expect(e.id).toBe(i);
    const a = g.nodes[e.a], b = g.nodes[e.b];
    expect(e.pts[0]).toEqual({ x: a.x, y: a.y });
    expect(e.pts[e.pts.length - 1]).toEqual({ x: b.x, y: b.y });
  });
  g.nodes.forEach((n, i) => {
    expect(n.id).toBe(i);
    const inc = g.edges.filter((e) => e.a === i).length + g.edges.filter((e) => e.b === i).length;
    expect(g.degree(i)).toBe(inc);
  });
}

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
});
