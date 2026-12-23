import { describe, it, expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { checkConsistent, checkPlanar } from './helpers';
import { dist, pointAtChainage, pointInPolygon, polylineLength, segIntersect } from '../../src/core/geom';
import { isRiverCrossing, STATION_PLOT_R } from '../../src/gen/transfers';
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

/** Walking reach from the centre: every class except motorway. */
function walkReach(p: Required<Pipeline>): Uint8Array {
  const g = p.g;
  const centreNode = g.nearestNode(p.centre, p.size);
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
  return reach;
}

/** Every station node, underground or not, has exactly one station_entrance, whose road node walking reaches from the centre. */
function checkEntrances(p: Required<Pipeline>, reach: Uint8Array, widened: number[] = []): void {
  const bad: string[] = [];
  for (const n of p.rail.nodes) {
    if (!n.station) continue;
    const ts = p.transfers.filter((t) => t.kind === 'station_entrance' && t.railNode === n.id);
    if (ts.length !== 1) bad.push(`station ${n.id}${n.station.underground ? ' (underground)' : ''}: ${ts.length} entrances`);
    else if (!reach[ts[0].roadNode]) bad.push(`station ${n.id}: entrance not reachable`);
    else if (n.station.underground) {
      // the nearest street node within 150 m; past that only where none is so near (then within 1200 m)
      const g = p.g;
      const street = (id: number): boolean => g.edgesAt(id).some((e) => ['main', 'local', 'lane'].includes(g.edges[e].cls));
      const d = dist(g.nodes[ts[0].roadNode], n);
      if (d > 1200 || (d > 150 && g.nodes.some((q) => reach[q.id] && street(q.id) && dist(q, n) <= 150))) bad.push(`station ${n.id}: entrance ${d} m off`);
      if (d > 150) widened.push(n.id);
    }
  }
  expect(bad).toEqual([]);
  if (p.size >= 6000) expect(p.rail.nodes.some((n) => n.station?.underground), 'an underground station').toBe(true);
}

function check(seed: number, size: number) {
  describe(`transfers seed ${seed} size ${size}`, () => {
    // plot type and name before the transfers stage converts any plots, and as it leaves them (the entrances stage,
    // which comes next, adds and converts plots of its own)
    type Snap = { type: string; name?: string; id: string };
    const before = new Map<object, Snap>();
    const after = new Map<object, Snap>();
    // the transfers as that stage made them: the entrances stage moves low-level stations' road nodes to their doors
    let made: Required<Pipeline>['transfers'] = [];
    const p = runPipeline(seed, {
      size,
      before: (stage, q) => {
        const into = stage === 'transfers' ? before : stage === 'entrances' ? after : null;
        if (into) for (const pl of q.plots!) into.set(pl, { type: pl.type, name: pl.address.name, id: pl.id });
        if (stage === 'entrances') made = q.transfers!.map((t) => ({ ...t }));
      },
    }) as Required<Pipeline>;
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
        const t = made.find((x) => x.kind === 'station_entrance' && x.railNode === s.id);
        expect(t, `station ${s.id}`).toBeDefined();
        const door = g.nodes[t!.roadNode];
        if (s.station!.underground) {
          // no building and no footpath: the entrance is a street node within 150 m (further only where no
          // street node is that near)
          const street = (id: number): boolean => g.edgesAt(id).some((e) => ['main', 'local', 'lane'].includes(g.edges[e].cls));
          expect(street(door.id)).toBe(true);
          const d = dist(door, s);
          if (d > 150) expect(g.nodes.some((q) => street(q.id) && dist(q, s) <= 150), `underground station ${s.id} entrance at ${d} m`).toBe(false);
          expect(d).toBeLessThanOrEqual(1200);
          continue;
        }
        expect(dist(door, s)).toBeLessThan(13);
        const fp = g.edgesAt(t!.roadNode).map((id) => g.edges[id]).filter((e) => e.cls === 'footpath');
        expect(fp.length).toBeGreaterThan(0);
        const e = fp[0];
        // its far end is a street node (some non-footpath, non-motorway edge, no motorway edge); a later footpath
        // (a landing's) may cross the link and split it at a footpath-only node: the link goes straight on there
        let far = g.nodes[e.a === t!.roadNode ? e.b : e.a];
        let at = e, from = g.nodes[t!.roadNode];
        for (let hop = 0; hop < 4 && g.edgesAt(far.id).every((id) => g.edges[id].cls === 'footpath'); hop++) {
          const dx = far.x - from.x, dy = far.y - from.y;
          const on = g.edgesAt(far.id).map((id) => g.edges[id]).filter((x) => x.id !== at.id)
            .map((x) => ({ x, n: g.nodes[x.a === far.id ? x.b : x.a] }))
            .sort((p, q) => ((q.n.x - far.x) * dx + (q.n.y - far.y) * dy) / dist(q.n, far) - ((p.n.x - far.x) * dx + (p.n.y - far.y) * dy) / dist(p.n, far));
          if (!on.length) break;
          from = far; at = on[0].x; far = on[0].n;
        }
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

    it('every station has an entrance', () => checkEntrances({ ...p, transfers: made }, reach));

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
        // walkable bridges over the river itself: motorways are not walkable, tributaries/canal do not count
        if (!e.bridge || e.cls === 'motorway') continue;
        const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
        if (isRiverCrossing(river, m, p.w.isWater)) xs.push(chainageOf(cl, m));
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

    it('no footpath crosses a plot except gap sites (and a station\'s own building); plot ids stay unique', () => {
      const doors = p.transfers.filter((t) => t.kind === 'station_entrance').map((t) => g.nodes[t.roadNode]);
      const bad: string[] = [];
      // plot bounding boxes, once (the same reject as testing every corner against the path's box)
      const n = p.plots.length;
      const px0 = new Float64Array(n), px1 = new Float64Array(n), py0 = new Float64Array(n), py1 = new Float64Array(n);
      p.plots.forEach((pl, i) => {
        px0[i] = Math.min(...pl.footprint.map((v) => v.x)); px1[i] = Math.max(...pl.footprint.map((v) => v.x));
        py0[i] = Math.min(...pl.footprint.map((v) => v.y)); py1[i] = Math.max(...pl.footprint.map((v) => v.y));
      });
      for (const e of g.edges) {
        if (e.cls !== 'footpath') continue;
        const xs = e.pts.map((v) => v.x), ys = e.pts.map((v) => v.y);
        const bx0 = Math.min(...xs) - 1, bx1 = Math.max(...xs) + 1, by0 = Math.min(...ys) - 1, by1 = Math.max(...ys) + 1;
        for (let i = 0; i < n; i++) {
          if (px1[i] < bx0 || px0[i] > bx1 || py1[i] < by0 || py0[i] > by1) continue;
          const pl = p.plots[i];
          if (pl.type === 'gap_site') continue;
          const f = pl.footprint;
          if (pl.type === 'station' && doors.some((d) => f.some((v) => dist(v, d) <= STATION_PLOT_R))) continue;
          let hit = pointInPolygon(e.pts[0], f);
          for (let i = 1; i < e.pts.length && !hit; i++) {
            for (let k = 0; k < f.length && !hit; k++) if (segIntersect(e.pts[i - 1], e.pts[i], f[k], f[(k + 1) % f.length])) hit = true;
          }
          if (hit) bad.push(`${e.id}x${pl.id}`);
        }
      }
      expect(bad.slice(0, 5)).toEqual([]);
      expect(new Set(p.plots.map((q) => q.id)).size).toBe(p.plots.length);
      for (const q of p.plots) if (q.type === 'gap_site') { expect(q.dwellings).toBe(0); expect(q.businessUnits).toBe(0); expect(q.address.number).toBeUndefined(); expect(q.address.subUnits).toBeUndefined(); }
      console.log(`size ${size} seed ${seed}: ${p.converted} plots converted to gap sites for footpaths`);
    });

    it('footpaths never demolish stations, schools, churches or the shopping centre (names kept)', () => {
      const bad: string[] = [];
      for (const [pl, b] of before) {
        if (!['station', 'school', 'church', 'shopping_centre'].includes(b.type)) continue;
        const a = after.get(pl)!;
        if (a.type !== b.type || a.name !== b.name) bad.push(`${b.type} ${b.name} -> ${a.type} ${a.name}`);
      }
      expect(bad).toEqual([]);
    });

    it('converted plots keep their number slot (car parks use the street\'s real scale)', () => {
      const slot = (id: string) => /\|(?:gap)?(\d+)\|/.exec(id)?.[1];
      let n = 0;
      const bad: string[] = [];
      for (const [pl, b] of before) {
        const a = after.get(pl)!;
        if (b.type === 'gap_site' || a.type !== 'gap_site') continue;
        n++;
        if (slot(a.id) !== slot(b.id)) bad.push(`${b.type} ${b.id} -> ${a.id}`);
      }
      console.log(`size ${size} seed ${seed}: ${n} converted, car parks among them: ${[...before].filter(([pl, b]) => b.type === 'car_park' && after.get(pl)!.type === 'gap_site').length}`);
      expect(bad).toEqual([]);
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

// small cities (the e2e / screenshot size): termini off the river, every station linked
check(2, 3000);
check(7, 3000);
check(2, 4000);
check(7, 4000);
check(1, 8000);
check(2, 8000);
check(1, 15000);
check(2, 15000);

// every station has an entrance: full size seeds 1-3 (1 and 2 above) and the size-6000 leftovers from project 1
for (const [seed, size] of [[3, 15000], [5, 6000], [8, 6000], [43, 6000]]) {
  describe(`station entrances seed ${seed} size ${size}`, () => {
    it('every station has an entrance', () => {
      const p = runPipeline(seed, { size }) as Required<Pipeline>;
      const widened: number[] = [];
      checkEntrances(p, walkReach(p), widened);
      // seed 43 (size 6000) has an underground station with no street node within 150 m: its entrance search widened
      // (seed 8 until version 3; no other seed 1-60 at this size needs it)
      if (seed === 43) expect(widened.length, 'widened underground entrances').toBeGreaterThan(0);
    }, 120000);
  });
}
