import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { fnv1a32, hashNumbers } from '../../src/core/hash';

/**
 * Digest of the stage-1 outputs (water bodies and graph, rail, roads) after running the pipeline up to the
 * rail stage. Bundled into QuickJS by the engine test and imported directly for V8, so both run this code.
 */
export function stage1Hash(seed: number, size: number): {
  h: number; bodies: number; lowlevel: number; railEdges: number; roadEdges: number; pittsburgh: boolean; entryEdge: number;
} {
  const p = runPipeline(seed, { size, until: 'rail' }) as Pipeline;
  let h = fnv1a32('stage1');
  const str = (s: string | undefined): void => { h = fnv1a32(s === undefined ? '\u0000' : `${s}\u0001`, h); };
  const nums = (a: number[]): void => { h = hashNumbers(a, h); };
  nums([p.w.bodies.length]);
  for (const b of p.w.bodies) {
    str(b.id); str(b.kind); str(b.name);
    nums([b.centreline.length]); for (const q of b.centreline) nums([q.x, q.y]);
    nums([b.width.length]); nums(b.width);
    nums([b.polygon.length]); for (const q of b.polygon) nums([q.x, q.y]);
    nums([b.level?.length ?? -1]); if (b.level) nums(b.level);
    str(b.nameUpstream); nums([b.splitS ?? -1]);
  }
  // land regions on a coarse lattice (500 m)
  for (let y = 250; y < size; y += 500) for (let x = 250; x < size; x += 500) nums([p.w.region({ x, y })]);
  nums([p.w.graph.nodes.length]);
  for (const n of p.w.graph.nodes) { nums([n.id, n.x, n.y]); str(n.kind); }
  nums([p.w.graph.edges.length]);
  for (const e of p.w.graph.edges) { nums([e.id, e.a, e.b, e.pts.length]); str(e.kind); for (const q of e.pts) nums([q.x, q.y]); }
  nums([p.rail.nodes.length]);
  for (const n of p.rail.nodes) {
    nums([n.id, n.x, n.y, n.station ? (n.station.terminus ? 2 : 1) : 0, n.station?.underground ? 1 : 0, n.junction ? 1 : 0, n.portal ? 1 : 0]);
  }
  nums([p.rail.edges.length]);
  for (const e of p.rail.edges) {
    nums([e.id, e.a, e.b, e.bridge ? 1 : 0, e.tunnel ? 1 : 0, e.pts.length]); for (const q of e.pts) nums([q.x, q.y]);
    for (const id of e.lineIds) str(id);
  }
  nums([p.rail.lines.length]);
  for (const l of p.rail.lines) { str(l.id); str(l.kind); nums([l.nodeIds.length]); nums(l.nodeIds); }
  nums([p.g.nodes.length]);
  for (const n of p.g.nodes) nums([n.id, n.x, n.y, p.g.isNodeRemoved(n.id) ? 1 : 0]);
  nums([p.g.edges.length]);
  for (const e of p.g.edges) {
    nums([e.id, e.a, e.b, e.width, e.bridge ? 1 : 0, p.g.isRemoved(e.id) ? 1 : 0, e.pts.length]); str(e.cls);
    for (const q of e.pts) nums([q.x, q.y]);
  }
  return {
    h: h >>> 0, bodies: p.w.bodies.length, lowlevel: p.rail.lines.filter((l) => l.kind === 'lowlevel').length,
    railEdges: p.rail.edges.length, roadEdges: p.g.edges.length,
    pittsburgh: p.w.bodies.some((b) => b.id === 'river-b'), entryEdge: p.t.courses.entry[0].edge,
  };
}
