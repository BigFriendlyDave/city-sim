import { waysAt } from '../../src/street/bridgeways';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildWalkGraph, walkPath } from '../../src/transit/walk';
import { heightAt } from '../../src/gen/terrain';
import type { City, GEdge, Plot } from '../../src/model/types';
import { deckAt } from '../../src/street/deck';
import { EYE_HEIGHT, STEP_LENGTH, keyStep, placeLabel, whereabouts, stepsFrom, viewpointAt, viewpointFacing } from '../../src/street/walk';
import { arrowHeight, buildScene } from '../../src/street/scene';
import type { Viewpoint } from '../../src/street/types';

const cities: City[] = [];
beforeAll(() => {
  cities.push(generateCity(2, { size: 3000 }), generateCity(1, { size: 15000 }));
}, 300_000);

const angDiff = (a: number, b: number): number => {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
};
const len = (e: GEdge): number => polylineLength(e.pts);
const degrees = (c: City): Map<number, number> => {
  const m = new Map<number, number>();
  for (const e of c.roads.edges) for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) m.set(n, (m.get(n) ?? 0) + 1);
  return m;
};
const at = (e: GEdge, s: number, c: City): Viewpoint => {
  const v = viewpointAt(c, pointAtChainage(e.pts, s).pt)!;
  expect(v.edgeId).toBe(e.id);
  return v;
};
/** Distance from p to the nearest road point, by brute force over every segment. */
function bruteNearest(c: City, p: Vec2): number {
  let best = Infinity;
  for (const e of c.roads.edges)
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
    }
  return best;
}

it('says where a viewpoint is: metres east and north of the map\'s bottom left corner, and the way it faces', () => {
  const p = { x: 8135.4, y: 10466.2 }, s = 15000;
  expect(whereabouts(s, p, 0)).toBe('E 8135 · N 4534 · facing east');
  // y runs down the map
  expect(whereabouts(s, p, Math.PI / 2)).toBe('E 8135 · N 4534 · facing south');
  expect(whereabouts(s, p, -Math.PI / 2)).toBe('E 8135 · N 4534 · facing north');
  expect(whereabouts(s, p, Math.PI)).toBe('E 8135 · N 4534 · facing west');
  expect(whereabouts(s, p, -Math.PI / 4 - 8 * Math.PI)).toBe('E 8135 · N 4534 · facing north-east');
  expect(whereabouts(s, p, 2 * Math.PI - 0.1)).toBe('E 8135 · N 4534 · facing east');
});

describe.each([0, 1])('street walk (city %i)', (k) => {
  const city = (): City => cities[k];

  it('snaps a point 5 m off a street onto it', () => {
    const c = city();
    const edges = c.roads.edges.filter((e) => len(e) > 60 && e.cls !== 'motorway').slice(0, 40);
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) {
      const { pt, dir } = pointAtChainage(e.pts, len(e) / 2);
      const q = { x: pt.x - dir.y * 5, y: pt.y + dir.x * 5 };
      const v = viewpointAt(c, q)!;
      expect(v).not.toBeNull();
      expect(dist(v.pos, q)).toBeLessThanOrEqual(bruteNearest(c, q) + 0.01);
      expect(dist(v.pos, q)).toBeLessThan(5.01);
      // the viewpoint lies on its edge at chainage s
      const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
      expect(dist(pointAtChainage(on.pts, v.s).pt, v.pos)).toBeLessThan(0.01);
    }
  });

  it('gives null for a point more than 150 m from any road', () => {
    const c = city();
    let found: Vec2 | null = null;
    for (let x = 0; x <= c.size && !found; x += 100)
      for (let y = 0; y <= c.size && !found; y += 100) if (bruteNearest(c, { x, y }) > 160) found = { x, y };
    // far outside the city is always out of reach
    expect(viewpointAt(c, { x: -500, y: -500 })).toBeNull();
    expect(viewpointAt(c, { x: NaN, y: 0 })).toBeNull();
    if (found) expect(viewpointAt(c, found)).toBeNull();
    // river centre: pick a river vertex far from roads if there is one
    for (const w of c.water.filter((w) => w.kind === 'river'))
      for (const p of w.centreline) if (bruteNearest(c, p) > 160) expect(viewpointAt(c, p)).toBeNull();
  }, 30_000); // it goes by dozens of stations, whose ways are laid then

  it('mid-edge: two steps of about 10 m with opposite headings', () => {
    const c = city();
    const edges = c.roads.edges.filter((e) => len(e) > 40).slice(0, 60);
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) {
      const v = at(e, len(e) / 2, c);
      // a station's own ways may come to a path there
      const steps = stepsFrom(c, v).filter((st) => st.to.edgeId < 1_000_000_000);
      expect(steps).toHaveLength(2);
      for (const st of steps) {
        expect(st.to.edgeId).toBe(e.id);
        expect(Math.abs(Math.abs(st.to.s - v.s) - 10)).toBeLessThanOrEqual(0.5);
      }
      expect(angDiff(steps[0].heading, steps[1].heading)).toBeCloseTo(Math.PI, 6);
    }
  });

  it('near a junction of degree k: k steps, one onto each edge leaving it', () => {
    const c = city();
    const deg = degrees(c);
    let tested = 0;
    for (const e of c.roads.edges) {
      if (tested >= 40) break;
      const kk = deg.get(e.b)!;
      if (kk < 3 || e.a === e.b || len(e) < 25) continue;
      const v = at(e, len(e) - 4, c);
      const steps = stepsFrom(c, v);
      expect(steps).toHaveLength(kk);
      const onto = steps.map((s) => s.to.edgeId).sort((p, q) => p - q);
      const want = c.roads.edges.filter((x) => x.a === e.b || x.b === e.b).map((x) => x.id).sort((p, q) => p - q);
      expect(onto).toEqual(want);
      tested++;
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('a dead end offers only the way back', () => {
    const c = city();
    const deg = degrees(c);
    let tested = 0;
    for (const e of c.roads.edges) {
      if (tested >= 40) break;
      if (e.a === e.b || len(e) < 25) continue;
      // from the paths to the stations one goes on over the footbridges
      if (c.rail.nodes.some((n) => n.station && e.pts.some((p) => dist(p, n) < 90))) continue;
      const ends: [number, number][] = [];
      if (deg.get(e.b) === 1) ends.push([e.b, len(e) - 3]);
      if (deg.get(e.a) === 1) ends.push([e.a, 3]);
      for (const [, s] of ends) {
        const steps = stepsFrom(c, at(e, s, c));
        expect(steps).toHaveLength(1);
        expect(steps[0].to.edgeId).toBe(e.id);
        tested++;
      }
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('100 steps, turning every way at junctions, never throw and stay on road edges', () => {
    const c = city();
    const ids = new Set(c.roads.edges.map((e) => e.id));
    const starts = c.roads.edges.filter((_, i) => i % Math.ceil(c.roads.edges.length / 8) === 0).slice(0, 8);
    for (const e of starts) {
      let v = at(e, len(e) / 2, c);
      for (let i = 0; i < 100; i++) {
        const steps = stepsFrom(c, v);
        expect(steps.length).toBeGreaterThan(0);
        v = steps[(i * 7) % steps.length].to; // vary the pick so junctions are taken every way
        expect(ids.has(v.edgeId)).toBe(true);
        const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
        expect(dist(pointAtChainage(on.pts, v.s).pt, v.pos)).toBeLessThan(0.01);
      }
    }
  });

  it('eye height: bridge deck (from the ground at one end to the other, or arched above that) or the ground, plus 1.7 m', () => {
    const c = city();
    const bridges = c.roads.edges.filter((e) => e.bridge && len(e) > 4).slice(0, 10);
    for (const e of bridges) {
      const a = e.pts[0], b = e.pts[e.pts.length - 1];
      const v = at(e, len(e) / 2, c);
      expect(v.z).toBeCloseTo(deckAt(c, e.pts, v.s) + 1.7, 9);
      expect(v.z).toBeGreaterThanOrEqual((heightAt(c.terrain, a.x, a.y) + heightAt(c.terrain, b.x, b.y)) / 2 + 1.7 - 1e-9);
      // no step at either end
      for (const [p, s] of [[a, 0], [b, len(e)]] as const) expect(Math.abs(deckAt(c, e.pts, s) - heightAt(c.terrain, p.x, p.y))).toBeLessThan(0.3);
    }
    const flat = c.roads.edges.filter((e) => !e.bridge && len(e) > 20).slice(0, 20);
    for (const e of flat) {
      const v = at(e, len(e) / 2, c);
      expect(v.z).toBeCloseTo(heightAt(c.terrain, v.pos.x, v.pos.y) + 1.7, 9);
    }
    if (k === 1) expect(bridges.length).toBeGreaterThan(0);
  });

  it('viewpointFacing stands on the plot\'s own street, in front of its front edge, and looks at the building', () => {
    const c = city();
    const plots = c.plots.filter((_, i) => i % Math.ceil(c.plots.length / 200) === 0);
    const streetOf = new Map(c.roads.edges.map((e) => [e.id, e.streetId]));
    // homes and shops face their street (within 20 m, villas have front gardens); stations, works and big sites may be set back (snap limit 60 m)
    const FRONTED = new Set(['tenement', 'terrace', 'semi', 'detached', 'villa', 'flats', 'shop', 'shop_with_flats']);
    let ok = 0, own = 0, fronted = 0;
    for (const pl of plots) {
      const v = viewpointFacing(c, pl);
      if (!v) continue;
      ok++;
      const [p0, p1] = pl.footprint;
      const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
      const cen = { x: 0, y: 0 };
      for (const q of pl.footprint) { cen.x += q.x / pl.footprint.length; cen.y += q.y / pl.footprint.length; }
      const d = dist(v.pos, mid);
      expect(d).toBeLessThan(60);
      if (FRONTED.has(pl.type)) { fronted++; expect(d, `${pl.id} ${pl.type}`).toBeLessThan(20); }
      if (streetOf.get(v.edgeId) === pl.streetId) own++;
      // in front: on the far side of the front edge from the building's centroid
      const nx = -(p1.y - p0.y), ny = p1.x - p0.x;
      const side = (q: { x: number; y: number }): number => nx * (q.x - mid.x) + ny * (q.y - mid.y);
      expect(Math.sign(side(v.pos)) * Math.sign(side(cen)), pl.id).toBeLessThanOrEqual(0);
      expect(angDiff(v.heading, Math.atan2(cen.y - v.pos.y, cen.x - v.pos.x))).toBeLessThan(0.2);
    }
    expect(ok).toBe(plots.length);
    expect(fronted).toBeGreaterThan(20);
    expect(own).toBeGreaterThan(ok * 0.9);
  });

  it('a step past a junction onto a short edge (under 10 m) stops at its far node and stays on the graph', () => {
    const c = city();
    const deg = degrees(c);
    const byNode = new Map<number, GEdge[]>();
    for (const e of c.roads.edges) for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) byNode.set(n, [...(byNode.get(n) ?? []), e]);
    let tested = 0;
    for (const e of c.roads.edges) {
      if (tested >= 20) break;
      if (e.a === e.b || len(e) < 25) continue;
      const shorts = (byNode.get(e.b) ?? []).filter((x) => x.id !== e.id && x.a !== x.b && len(x) < 10);
      if (!shorts.length) continue;
      const v = at(e, len(e) - 4, c);
      const steps = stepsFrom(c, v);
      expect(steps).toHaveLength(deg.get(e.b)!);
      for (const st of steps) {
        const on = c.roads.edges.find((x) => x.id === st.to.edgeId)!;
        expect(st.to.s).toBeGreaterThanOrEqual(0);
        expect(st.to.s).toBeLessThanOrEqual(len(on) + 1e-9);
        expect(dist(pointAtChainage(on.pts, st.to.s).pt, st.to.pos)).toBeLessThan(0.01);
      }
      tested++;
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('placeLabel names the street and ranges the plots on each side', () => {
    const c = city();
    let withBoth = 0;
    for (const e of c.roads.edges.filter((x) => x.streetId && len(x) > 40).slice(0, 80)) {
      // another road may cross this point and win the snap, so label the edge the viewpoint landed on
      const v = viewpointAt(c, pointAtChainage(e.pts, len(e) / 2).pt)!;
      const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
      const lab = placeLabel(c, v);
      expect(lab.street).toBe(on.streetId === undefined ? null : c.streets.find((s) => s.id === on.streetId)!.name);
      for (const r of [lab.left, lab.right]) if (r !== null) expect(r).toMatch(/^\d+(–\d+)?$/);
      if (lab.left && lab.right) withBoth++;
    }
    expect(withBoth).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const c = city();
    const e = c.roads.edges.find((x) => len(x) > 40)!;
    const p = pointAtChainage(e.pts, len(e) / 2).pt;
    const v1 = viewpointAt(c, p)!, v2 = viewpointAt(c, p)!;
    expect(v1).toEqual(v2);
    expect(stepsFrom(c, v1)).toEqual(stepsFrom(c, v2));
    expect(placeLabel(c, v1)).toEqual(placeLabel(c, v2));
  });
});

describe('the view of a station entrance', () => {
  let c: City;
  beforeAll(() => { c = generateCity(4, { size: 4000 }); }, 120_000);
  const front = (p: Plot, q: Vec2): number => {
    const [a, b, , e] = p.footprint;
    const nx = a.x - e.x, ny = a.y - e.y, l = Math.hypot(nx, ny);
    void b;
    return ((q.x - p.entrance!.door.x) * nx + (q.y - p.entrance!.door.y) * ny) / l;
  };

  it('stands in front of the door, near enough to read the sign, looking at it', () => {
    let open = 0, road = 0;
    for (const p of c.plots.filter((q) => q.entrance)) {
      const v = viewpointFacing(c, p)!;
      expect(v, p.address.name).toBeTruthy();
      expect(front(p, v.pos), p.address.name).toBeGreaterThan(1);
      expect(dist(v.pos, p.entrance!.door), p.address.name).toBeLessThan(40);
      expect(angDiff(v.heading, Math.atan2(p.entrance!.door.y - v.pos.y, p.entrance!.door.x - v.pos.x)), p.address.name).toBeLessThan(0.4);
      if (v.open) open++; else road++;
    }
    expect(open).toBeGreaterThan(0); // some stand free, far from any street
    expect(road).toBeGreaterThan(open);
  });

  it('from open ground, forward does not jump back to the street behind; back, or turning round, does', () => {
    for (const p of c.plots.filter((q) => q.entrance)) {
      const v = viewpointFacing(c, p)!;
      if (!v.open) continue;
      const steps = stepsFrom(c, v);
      const round = steps[0].heading;
      // arriving, the street is behind the viewer
      expect(angDiff(v.heading, round), p.address.name).toBeGreaterThan(Math.PI / 2);
      expect(keyStep(v, steps, v.heading, 'ArrowUp'), p.address.name).toBeNull();
      expect(keyStep(v, steps, v.heading, 'ArrowDown')).toBe(steps[0]);
      expect(keyStep(v, steps, round, 'ArrowUp')).toBe(steps[0]);
      expect(keyStep(v, steps, round, 'ArrowDown')).toBeNull();
    }
  });

  it('on a road, a key takes the step nearest the way asked, however far round', () => {
    const p = c.plots.filter((q) => q.entrance).find((q) => !viewpointFacing(c, q)!.open)!;
    const v = viewpointFacing(c, p)!;
    const steps = stepsFrom(c, v);
    for (const h of [0, 1.5, 3, 4.5]) {
      for (const [key, want] of [['ArrowUp', h], ['ArrowDown', h + Math.PI]] as const) {
        const best = [...steps].sort((a, b) => angDiff(a.heading, want) - angDiff(b.heading, want))[0];
        expect(keyStep(v, steps, h, key)).toBe(best);
      }
    }
  });

  it('the arrow lies on the ground where it is drawn, however long the step', () => {
    let buried = 0, open = 0;
    for (const city of [c, generateCity(1, { size: 4000 })]) {
      for (const p of city.plots.filter((q) => q.entrance)) {
        const v = viewpointFacing(city, p)!;
        const sc = buildScene(city, v);
        for (const s of stepsFrom(city, v)) {
          const y = arrowHeight(city, sc.ground, v, s, 6);
          const old = v.z - 1.7 + (s.to.z - v.z) * 0.6 + 0.12;
          if (!v.open) { expect(y).toBeCloseTo(old, 9); continue; }
          open++;
          const cos = Math.cos(s.heading), sin = Math.sin(s.heading);
          // the arrow's centre, tip and wings
          const pts = [[0, 0], [1.6, 0], [-1.1, 1.3], [-1.1, -1.3]].map(([a, b]) => ({ x: v.pos.x + cos * (6 + a) - sin * b, y: v.pos.y + sin * (6 + a) + cos * b }));
          const zs = pts.map((q) => heightAt(city.terrain, q.x, q.y));
          expect(y, p.address.name).toBeGreaterThan(Math.max(...zs));
          expect(y, p.address.name).toBeLessThan(Math.max(...zs) + 1.2);
          if (old < zs[0]) buried++;
        }
      }
    }
    expect(open).toBeGreaterThan(0);
    expect(buried).toBeGreaterThan(0); // the straight line to the road would have put some under the ground
  }, 120_000);

  it('from open ground there is one step, back to the street', () => {
    const p = c.plots.filter((q) => q.entrance).find((q) => viewpointFacing(c, q)!.open)!;
    const v = viewpointFacing(c, p)!;
    const steps = stepsFrom(c, v);
    expect(steps.length).toBe(1);
    expect(steps[0].to.open).toBeUndefined();
    expect(viewpointAt(c, steps[0].to.pos, 1)).not.toBeNull();
    expect(stepsFrom(c, steps[0].to).length).toBeGreaterThan(0);
  });
});

/** The drawn ground (the scene's mesh of triangles) at p. */
function meshHeight(c: City, p: Vec2): number {
  const { x0, y0, step, n, z } = buildScene(c, { pos: p }, 20).ground;
  const fx = (p.x - x0) / step, fy = (p.y - y0) / step;
  const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy));
  const u = fx - i, v = fy - j;
  const z00 = z[j * n + i], z10 = z[j * n + i + 1], z01 = z[(j + 1) * n + i], z11 = z[(j + 1) * n + i + 1];
  return u >= v ? z00 + u * (z10 - z00) + v * (z11 - z10) : z00 + u * (z11 - z01) + v * (z01 - z00);
}

/**
 * Step from `start` along the road nodes of a route until within one step of its end, always by a step the viewer is
 * offered; returns where each step ends.
 */
function follow(c: City, start: Viewpoint, nodes: number[], short = 0): Viewpoint[] {
  // each stretch of the route: its edge, the distance walked before it, and whether it is walked from a to b
  const legs = new Map<number, { before: number; forward: boolean; len: number }>();
  let total = 0;
  for (let i = 1; i < nodes.length; i++) {
    const [a, b] = [nodes[i - 1], nodes[i]];
    const e = c.roads.edges.filter((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a)).sort((p, q) => len(p) - len(q))[0];
    legs.set(e.id, { before: total, forward: e.a === a, len: len(e) });
    total += len(e);
  }
  const along = (v: Viewpoint): number => {
    const l = legs.get(v.edgeId);
    return l ? l.before + (l.forward ? v.s : l.len - v.s) : -1;
  };
  const seen = [start];
  let v = start;
  while (total - along(v) > STEP_LENGTH + short) {
    const here = along(v);
    const next = stepsFrom(c, v).map((s) => s.to).filter((to) => along(to) > here && along(to) - here <= STEP_LENGTH + 1e-6)
      .sort((p, q) => along(q) - along(p))[0];
    expect(next, `stuck at ${here.toFixed(1)} of ${total.toFixed(1)} m, edge ${v.edgeId}`).toBeDefined();
    v = next;
    seen.push(v);
  }
  return seen;
}

describe('street walk through second station exits', () => {
  it('steps the whole way along every one and back, never below the ground', () => {
    const c = generateCity(4, { size: 4000 }), p = runPipeline(4, { size: 4000, until: 'entrances' }) as Required<Pipeline>;
    const wg = buildWalkGraph(c.roads);
    expect(p.stationExits.length).toBeGreaterThan(0);
    for (const x of p.stationExits) {
      const from = c.transfers.find((t) => t.kind === 'station_entrance' && t.railNode === x.railNode)!.roadNode;
      const route = walkPath(wg, from, x.to, 1e6)!.nodes;
      for (const id of x.edgeIds) {
        const e = c.roads.edges[id];
        expect(route.some((n, i) => i > 0 && ((route[i - 1] === e.a && n === e.b) || (route[i - 1] === e.b && n === e.a))), `station ${x.railNode}: new edge ${id} is on the way`).toBe(true);
        // and it is the edge `follow` takes between them: no other is as short
        expect(c.roads.edges.filter((o) => o.id !== id && ((o.a === e.a && o.b === e.b) || (o.a === e.b && o.b === e.a)) && len(o) <= len(e))).toEqual([]);
      }
      const start = (nodes: number[]): Viewpoint => {
        const [a, b] = nodes;
        const e = c.roads.edges.find((q) => (q.a === a && q.b === b) || (q.a === b && q.b === a))!;
        return at(e, e.a === a ? 0.5 + (a === from ? short : 0) : len(e) - 0.5 - (a === from ? short : 0), c);
      };
      // the path may end before the rails
      const first = c.roads.edges.find((q) => (q.a === from && q.b === route[1]) || (q.b === from && q.a === route[1]))!, kept = waysAt(c, c.rail.nodes.find((n) => n.id === x.railNode)!).left.get(first.id);
      const short = kept ? (first.a === from ? kept[0] : len(first) - kept[1]) : 0;
      expect(short).toBeLessThanOrEqual(60);
      const out = follow(c, start(route), route);
      const back = follow(c, start([...route].reverse()), [...route].reverse(), short);
      expect(dist(out[out.length - 1].pos, c.roads.nodes[x.to])).toBeLessThanOrEqual(STEP_LENGTH + 1e-6);
      expect(dist(back[back.length - 1].pos, c.roads.nodes[from])).toBeLessThanOrEqual(STEP_LENGTH + short + 1e-6);
      for (const v of [...out, ...back]) {
        const k = `station ${x.railNode} at ${v.pos.x.toFixed(0)},${v.pos.y.toFixed(0)}`;
        expect(v.z - heightAt(c.terrain, v.pos.x, v.pos.y), k).toBeGreaterThanOrEqual(EYE_HEIGHT - 1e-9);
        expect(v.z - meshHeight(c, v.pos), k).toBeGreaterThan(1);
      }
    }
  }, 600_000);
});
