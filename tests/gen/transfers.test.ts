import { describe, it, expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { checkConsistent, checkPlanar } from './helpers';
import { dist, pointAtChainage, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

function chainageOf(pts: Vec2[], p: Vec2): number {
  let best = 0, bd = Infinity, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = dist(p, { x: a.x + dx * t, y: a.y + dy * t });
    if (d < bd) { bd = d; best = acc + Math.sqrt(l2) * t; }
    acc += Math.sqrt(l2);
  }
  return best;
}

function check(seed: number, size: number) {
  describe(`transfers seed ${seed} size ${size}`, () => {
    const p = runPipeline(seed, { size }) as Required<Pipeline>;
    const g = p.g;
    const centreNode = g.nearestNode(p.centre, size);

    // walking reach from the centre: every class except motorway
    const reach = new Uint8Array(g.nodes.length);
    const stack = [centreNode];
    reach[centreNode] = 1;
    while (stack.length) {
      const n = stack.pop()!;
      for (const eid of g.edgesAt(n)) {
        const e = g.edges[eid];
        if (e.cls === 'motorway') continue;
        const o = e.a === n ? e.b : e.a;
        if (!reach[o]) { reach[o] = 1; stack.push(o); }
      }
    }

    it('every station has a station_entrance linked by a footpath to a street node', () => {
      const stations = p.rail.nodes.filter((n) => n.station);
      expect(stations.length).toBeGreaterThan(0);
      const lens: number[] = [];
      for (const s of stations) {
        const t = p.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === s.id);
        expect(t, `station ${s.id}`).toBeDefined();
        const door = g.nodes[t!.roadNode];
        expect(dist(door, s)).toBeLessThan(13);
        const fp = g.edgesAt(t!.roadNode).map((id) => g.edges[id]).filter((e) => e.cls === 'footpath');
        expect(fp.length).toBeGreaterThan(0);
        const e = fp[0];
        const far = g.nodes[e.a === t!.roadNode ? e.b : e.a];
        // its far end is a street node (some non-footpath, non-motorway edge, no motorway edge)
        const cls = g.edgesAt(far.id).map((id) => g.edges[id].cls);
        expect(cls.some((c) => c === 'main' || c === 'local' || c === 'lane')).toBe(true);
        expect(cls.includes('motorway')).toBe(false);
        lens.push(polylineLength(e.pts));
        // when a street node lies within 150 m, the link is no longer than that reach plus detour
        if (g.nodesNear(door, 150).some((id) => g.edgesAt(id).some((x) => ['main', 'local', 'lane'].includes(g.edges[x].cls)))) {
          expect(polylineLength(e.pts)).toBeLessThanOrEqual(300);
        }
      }
      console.log(`size ${size} seed ${seed} station link lengths (m):`, lens.map((l) => Math.round(l)).join(','));
    });

    it('every water landing has a landing transfer', () => {
      const landings = p.w.graph.nodes.filter((n) => n.kind === 'landing');
      expect(landings.length).toBeGreaterThan(0);
      for (const w of landings) {
        const t = p.transfers.find((x) => x.kind === 'landing' && x.waterNode === w.id);
        expect(t, `landing ${w.id}`).toBeDefined();
        expect(g.edgesAt(t!.roadNode).some((id) => g.edges[id].cls === 'footpath')).toBe(true);
      }
    });

    it('every 1.5 km of river has a road bridge or footbridge', () => {
      const river = p.w.bodies.find((b) => b.kind === 'river')!;
      const cl = river.centreline;
      const total = polylineLength(cl);
      const xs: number[] = [];
      for (const e of g.edges) {
        if (!e.bridge) continue;
        const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
        const s = chainageOf(cl, m);
        if (p.w.isWater(m.x, m.y) && dist(pointAtChainage(cl, s).pt, m) <= 400) xs.push(s);
      }
      xs.sort((a, b) => a - b);
      const pts = [0, ...xs, total];
      let worst = 0;
      for (let i = 1; i < pts.length; i++) worst = Math.max(worst, pts[i] - pts[i - 1]);
      console.log(`size ${size} seed ${seed}: ${xs.length} river crossings, ${p.transfers.filter((t) => t.kind === 'footbridge').length} footbridges, widest gap ${Math.round(worst)} m`);
      expect(worst).toBeLessThanOrEqual(1500 + 1);
    });

    it('footbridges are footpath edges with bridge=true over water', () => {
      for (const t of p.transfers.filter((x) => x.kind === 'footbridge')) {
        let found = false;
        for (const id of g.edgesAt(t.roadNode)) if (g.edges[id].cls === 'footpath') found = true;
        expect(found).toBe(true);
      }
      const fb = g.edges.filter((e) => e.cls === 'footpath' && e.bridge);
      for (const e of fb) {
        const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
        expect(p.w.isWater(m.x, m.y)).toBe(true);
      }
    });

    it('walking (no motorways) connects every entrance, landing and footbridge to the centre', () => {
      for (const t of p.transfers) expect(reach[t.roadNode], `${t.id}`).toBe(1);
    });

    it('footpaths never touch motorways except as passing under bridge pieces; graph stays planar', () => {
      for (const e of g.edges) {
        if (e.cls !== 'footpath') continue;
        for (const n of [e.a, e.b]) for (const id of g.edgesAt(n)) expect(g.edges[id].cls).not.toBe('motorway');
      }
      checkConsistent(g);
      checkPlanar(g);
    });
  });
}

check(1, 8000);
check(2, 8000);
check(1, 15000);
