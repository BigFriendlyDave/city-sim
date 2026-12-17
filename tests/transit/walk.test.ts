import { describe, it, expect } from 'vitest';
import { buildWalkGraph, walkFrom, walkPath, MinHeap } from '../../src/transit/walk';
import { findInterchanges } from '../../src/gen/transit';
import type { GEdge, Graph, RoadClass, TransitStop } from '../../src/model/types';

/** A 100 m square 0(0,0) 1(100,0) 2(100,100) 3(0,100), plus a motorway on the diagonal 0-2. */
function square(): Graph {
  const nodes = [{ id: 0, x: 0, y: 0 }, { id: 1, x: 100, y: 0 }, { id: 2, x: 100, y: 100 }, { id: 3, x: 0, y: 100 }];
  const e = (id: number, a: number, b: number, cls: RoadClass): GEdge => ({
    id, a, b, cls, width: 8, bridge: false, pts: [{ x: nodes[a].x, y: nodes[a].y }, { x: nodes[b].x, y: nodes[b].y }],
  });
  return { nodes, edges: [e(0, 0, 1, 'local'), e(1, 1, 2, 'local'), e(2, 2, 3, 'lane'), e(3, 3, 0, 'footpath'), e(4, 0, 2, 'motorway')] };
}

describe('walking graph', () => {
  it('walks round motorways, not along them', () => {
    const g = buildWalkGraph(square());
    expect(walkFrom(g, 0, 1000).get(2)).toBeCloseTo(200, 9);
  });

  it('stops at the distance limit', () => {
    const g = buildWalkGraph(square());
    const r = walkFrom(g, 0, 150);
    expect(r.has(2)).toBe(false);
    expect(r.get(1)).toBeCloseTo(100, 9);
    expect(r.get(0)).toBe(0);
  });

  it('breaks path ties by lower node id', () => {
    const g = buildWalkGraph(square());
    expect(walkPath(g, 0, 2, 1000)).toEqual({ metres: 200, nodes: [0, 1, 2] });
    expect(walkPath(g, 0, 2, 150)).toBeNull();
  });

  it('heap pops by key, then value', () => {
    const h = new MinHeap();
    for (const [k, v] of [[5, 1], [2, 9], [2, 3], [7, 0]]) h.push(k, v);
    const out: number[] = [];
    while (h.size) out.push(h.pop());
    expect(out).toEqual([3, 9, 1, 0]);
  });
});

describe('interchanges', () => {
  const stop = (id: string, entrance: number): TransitStop => ({ id, name: id, at: { x: 0, y: 0 }, entrance, routeIds: [] });
  it('pairs stops within 150 m walk, in id order', () => {
    const g = buildWalkGraph(square());
    const r = findInterchanges([stop('u2', 1), stop('r7', 0), stop('u9', 2)], g);
    expect(r.map((i) => [i.a, i.b, i.metres])).toEqual([['r7', 'u2', 100], ['u2', 'u9', 100]]);
    expect(r[0].minutes).toBeCloseTo(100 / 1000 / 5 * 60, 9);
  });

  it('pairs only stops of different routes', () => {
    const g = buildWalkGraph(square());
    const a = { ...stop('u1', 0), routeIds: ['U1'] }, b = { ...stop('u2', 1), routeIds: ['U1'] };
    const c = { ...stop('r5', 3), routeIds: ['L1', 'U1'] }, d = { ...stop('r9', 2), routeIds: ['L2'] };
    // u1-u2 and r5-u1 share U1 (100 m apart); r9 shares nothing and is 100 m from u2 and from r5
    expect(findInterchanges([a, b, c, d], g).map((i) => [i.a, i.b])).toEqual([['r5', 'r9'], ['r9', 'u2']]);
  });
});
