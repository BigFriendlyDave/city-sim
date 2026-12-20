import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity, runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { segIntersect } from '../../src/core/geom';
import { segDist2 } from '../../src/gen/plotgeom';
import { datan2 } from '../../src/core/dmath';
import { buildWalkGraph, walkFrom, walkPath } from '../../src/transit/walk';
import { railRoutes } from '../../src/gen/transit/rail';
import { campusAnchors, planUnderground, undergroundAnchors } from '../../src/gen/transit/underground';
import { INTERCHANGE_M } from '../../src/gen/transit';
import type { City, TransitRoute } from '../../src/model/types';
import type { Water } from '../../src/gen/water';

interface Case { what: string; city: City; w: Water; k: number }
const full: Case[] = [];
const small: Case[] = [];
const mk = (seed: number, size: number): Case => ({
  what: `${seed}@${size}`, city: generateCity(seed, { size }), w: (runPipeline(seed, { size, until: 'water' }) as Pipeline).w, k: size / 15000,
});
beforeAll(() => {
  for (const s of [1, 8, 21]) full.push(mk(s, 15000));
  for (const [s, z] of [[1, 4000], [1, 6000], [4, 6000], [12, 6000], [5, 3000]]) small.push(mk(s, z));
}, 1_200_000);

const ug = (c: City): TransitRoute[] => c.transit!.routes.filter((r) => r.mode === 'underground');
const stopAt = (c: City, id: string) => c.transit!.stops.find((s) => s.id === id)!;
const distToPolyline = (p: { x: number; y: number }, pts: { x: number; y: number }[]): number => {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, segDist2(p.x, p.y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y));
  return Math.sqrt(best);
};

describe('underground crossing routes', () => {
  it('full size has 1-3 underground routes, one loop', () => {
    let crossers = 0;
    for (const { what, city } of full) {
      const r = ug(city);
      expect(r.length, what).toBeGreaterThanOrEqual(1);
      expect(r.length, what).toBeLessThanOrEqual(3);
      expect(r.filter((x) => x.loop).length, what).toBe(1);
      crossers += r.filter((x) => !x.loop).length;
    }
    expect(crossers).toBeGreaterThan(0);
  });

  it('crossing routes do not double back', () => {
    for (const { what, city } of [...full, ...small]) {
      for (const r of ug(city).filter((x) => !x.loop)) {
        const pts = r.stopIds.map((id) => stopAt(city, id).at);
        const a = pts[0], b = pts[pts.length - 1];
        const ux = b.x - a.x, uy = b.y - a.y;
        const proj = pts.map((q) => (q.x - a.x) * ux + (q.y - a.y) * uy);
        for (let i = 1; i < proj.length; i++) expect(proj[i], `${what} ${r.id} stop ${i}`).toBeGreaterThan(proj[i - 1]);
        expect(r.stopIds.length).toBeGreaterThanOrEqual(2);
        expect(r.minutes.length).toBe(r.stopIds.length - 1);
        expect(r.name).toBe(`${stopAt(city, r.stopIds[0]).name} \u2013 ${stopAt(city, r.stopIds[r.stopIds.length - 1]).name}`);
      }
    }
  });

  it('crossing routes share stops with the loop where they meet', () => {
    let shared = 0;
    for (const { city } of full) for (const s of city.transit!.stops) if (s.routeIds.filter((x) => x.startsWith('U')).length > 1) shared++;
    expect(shared).toBeGreaterThan(0);
  });
});

describe('underground loop', () => {
  it('full size has a loop of 12-16 stations', () => {
    for (const { what, city } of full) {
      const loops = ug(city).filter((r) => r.loop);
      expect(loops.length, what).toBe(1);
      expect(loops[0].stopIds.length, what).toBeGreaterThanOrEqual(12);
      expect(loops[0].stopIds.length, what).toBeLessThanOrEqual(16);
      expect(loops[0].minutes.length).toBe(loops[0].stopIds.length);
    }
  });

  it('loop does not double back', () => {
    for (const { what, city } of [...full, ...small]) {
      for (const r of ug(city).filter((x) => x.loop)) {
        const c = city.centre;
        const ang = r.stopIds.map((id) => { const s = stopAt(city, id); return datan2(s.at.y - c.y, s.at.x - c.x); });
        let total = 0;
        const steps: number[] = [];
        for (let i = 0; i < ang.length; i++) {
          let d = ang[(i + 1) % ang.length] - ang[i];
          while (d <= -Math.PI) d += 2 * Math.PI;
          while (d > Math.PI) d -= 2 * Math.PI;
          steps.push(d); total += d;
        }
        const dir = Math.sign(total);
        for (const d of steps) expect(Math.sign(d), `${what} ${r.id}`).toBe(dir);
        expect(Math.abs(Math.abs(total) - 2 * Math.PI), what).toBeLessThan(1e-6);
        const t = r.track;
        for (let i = 1; i < t.length; i++) {
          for (let j = i + 2; j < t.length; j++) {
            if (i === 1 && j === t.length - 1) continue; // the closing segment meets the first
            expect(segIntersect(t[i - 1], t[i], t[j - 1], t[j]) !== null, `${what} ${r.id} self-crossing ${i} ${j}`).toBe(false);
          }
        }
      }
    }
  });

  it('loop crosses the river (both rivers in a Pittsburgh-like city)', () => {
    for (const { what, city, w } of full) {
      const loop = ug(city).find((r) => r.loop)!;
      const regions = new Set(loop.stopIds.map((id) => w.region(stopAt(city, id).at)));
      expect(regions.size, what).toBeGreaterThanOrEqual(w.bodies.some((b) => b.id === 'river-b') ? 3 : 2);
    }
  });

  it('underground stations are dry with a same-bank entrance', () => {
    for (const { what, city, w } of [...full, ...small]) {
      for (const s of city.transit!.stops.filter((x) => x.id.startsWith('u'))) {
        const e = city.roads.nodes[s.entrance];
        expect(w.isWater(s.at.x, s.at.y), `${what} ${s.id}`).toBe(false);
        expect(w.region(e), `${what} ${s.id}`).toBe(w.region(s.at));
        expect(w.segmentWet(s.at, e), `${what} ${s.id}`).toBe(false);
      }
    }
  });

  it('no underground station on rail track', () => {
    for (const { what, city, k } of [...full, ...small]) {
      for (const s of city.transit!.stops.filter((x) => x.id.startsWith('u'))) {
        for (const e of city.rail.edges) expect(distToPolyline(s.at, e.pts), `${what} ${s.id} rail ${e.id}`).toBeGreaterThanOrEqual(60 * k - 1e-6);
      }
    }
  });

  it('each underground route interchanges with rail', () => {
    for (const { what, city } of [...full, ...small]) {
      for (const r of ug(city)) {
        const mine = new Set(r.stopIds);
        const ok = city.transit!.interchanges.some((i) => (mine.has(i.a) && i.b.startsWith('r')) || (mine.has(i.b) && i.a.startsWith('r')));
        expect(ok, `${what} ${r.id}`).toBe(true);
      }
    }
  });

  it('anchors on the centre\'s rail termini', () => {
    for (const { what, city } of full) {
      const loop = ug(city).find((r) => r.loop)!;
      const termini = new Set(city.transit!.stops.filter((s) => s.railNode !== undefined && city.rail.nodes[s.railNode].station!.terminus).map((s) => s.id));
      const mine = new Set(loop.stopIds);
      const ok = city.transit!.interchanges.some((i) => (mine.has(i.a) && termini.has(i.b)) || (mine.has(i.b) && termini.has(i.a)));
      expect(ok, what).toBe(true);
    }
  });

  it('every route has at least 2 stops, small sizes', () => {
    for (const { what, city } of small) {
      expect(ug(city).length, what).toBeGreaterThanOrEqual(1);
      for (const r of city.transit!.routes) expect(r.stopIds.length, `${what} ${r.id}`).toBeGreaterThanOrEqual(2);
    }
  });

  it('keeps clear of the low-level tunnels', () => {
    for (const { what, city, k } of [...full, ...small]) {
      const tunnels = city.rail.edges.filter((e) => e.tunnel).map((e) => e.pts);
      for (const r of ug(city)) {
        let run = 0;
        const t = r.track;
        for (let i = 1; i < t.length; i++) {
          const near = tunnels.some((pts) => distToPolyline(t[i], pts) < 25 * k);
          const step = Math.hypot(t[i].x - t[i - 1].x, t[i].y - t[i - 1].y);
          run = near ? run + step : 0;
          expect(run, `${what} ${r.id} at ${i}`).toBeLessThanOrEqual(160 * k + 20);
        }
      }
    }
  });

  it('names are unique among underground stops', () => {
    for (const { what, city } of [...full, ...small]) {
      const names = city.transit!.stops.filter((s) => s.id.startsWith('u')).map((s) => s.name);
      expect(new Set(names).size, what).toBe(names.length);
    }
  });

  it('underground ride minutes follow track length at 30 km/h', () => {
    for (const { what, city } of full) {
      for (const r of ug(city)) {
        let len = 0;
        for (let i = 1; i < r.track.length; i++) len += Math.hypot(r.track[i].x - r.track[i - 1].x, r.track[i].y - r.track[i - 1].y);
        const sum = r.minutes.reduce((a, b) => a + b, 0);
        expect(Math.abs(sum - (len / 1000 / 30) * 60), what).toBeLessThan(1e-6);
        expect(r.headway).toBe(4);
      }
    }
  });

  it('entrances are walkable to the rail interchange', () => {
    for (const { what, city } of full.slice(0, 1)) {
      const g = buildWalkGraph(city.roads);
      for (const i of city.transit!.interchanges) {
        expect(walkPath(g, stopAt(city, i.a).entrance, stopAt(city, i.b).entrance, 150), `${what} ${i.a}-${i.b}`).not.toBeNull();
      }
    }
  });
});

describe('underground on every small map', () => {
  /** Distance between each pair of neighbouring stops of an underground route, as a fraction of 600 m x k (a loop's closing pair included). */
  const gaps = (c: City, r: TransitRoute): number[] => {
    const k = c.size / 15000, m = r.stopIds.length, out: number[] = [];
    for (let i = 0; i < (r.loop ? m : m - 1); i++) {
      const a = stopAt(c, r.stopIds[i]).at, b = stopAt(c, r.stopIds[(i + 1) % m]).at;
      out.push(Math.hypot(a.x - b.x, a.y - b.y) / (600 * k));
    }
    return out;
  };

  it('neighbouring stations at least 0.7 x spacing apart, the loop closing pair included', () => {
    for (const { what, city } of [...full, ...small]) {
      for (const r of ug(city)) expect(Math.min(...gaps(city, r)), `${what} ${r.id}`).toBeGreaterThanOrEqual(0.7);
    }
  });

  it('seeds 1-25 at size 4000 all get an underground route with spaced stations', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const c = generateCity(seed, { size: 4000 });
      const routes = ug(c);
      expect(routes.length, `seed ${seed}`).toBeGreaterThanOrEqual(1);
      for (const r of routes) {
        expect(r.stopIds.length, `seed ${seed} ${r.id}`).toBeGreaterThanOrEqual(3);
        expect(Math.min(...gaps(c, r)), `seed ${seed} ${r.id}`).toBeGreaterThanOrEqual(0.7);
      }
    }
  }, 300_000);
});

describe('campus anchors', () => {
  const pipes: [number, Pipeline][] = [];
  beforeAll(() => {
    // seed 5: a station at a college core whose district name was free (it took the district name before)
    for (const s of [1, 2, 5, 8]) pipes.push([s, runPipeline(s, { size: 15000, until: 'units' }) as Pipeline]);
  }, 1_200_000);

  it('campus anchors', () => {
    for (const [seed, p] of pipes) {
      expect(p.universities.length, `${seed}`).toBeGreaterThan(0);
      const ca = campusAnchors(p.universities);
      expect(ca.length, `${seed}`).toBe(p.universities.reduce((s, u) => s + u.cores.length, 0));
      for (const u of p.universities) {
        u.cores.forEach((core, i) => {
          const a = ca.find((x) => x.key === `${u.id}:${i}`)!;
          expect(a, `${seed} ${u.id}:${i}`).toBeTruthy();
          expect(a.prio).toBe(2);
          expect(a.name).toBe(core.name);
          expect(a.at).toEqual(core.at);
        });
      }
      // in the siting list: after every rail anchor, before every high street and parade
      const rail = railRoutes(p.rail, p.transfers);
      const list = undergroundAnchors(p, rail.stops);
      const sorted = [...list].sort((x, y) => x.prio - y.prio || (x.key < y.key ? -1 : 1));
      const idx = (key: string): number => sorted.findIndex((x) => x.key === key);
      const campusIdx = ca.map((a) => idx(a.key));
      expect(campusIdx.every((i) => i >= 0), `${seed}`).toBe(true);
      const railIdx = list.filter((x) => x.rail).map((x) => idx(x.key));
      const shopIdx = p.shopping.filter((s) => s.kind !== 'hub').map((s) => idx(s.id)).filter((i) => i >= 0);
      expect(Math.min(...campusIdx), `${seed}`).toBeGreaterThan(Math.max(...railIdx));
      if (shopIdx.length) expect(Math.max(...campusIdx), `${seed}`).toBeLessThan(Math.min(...shopIdx));

      const plan = planUnderground(seed, p, rail.stops);
      const names = new Set(p.universities.flatMap((u) => u.cores.map((c) => c.name)));
      const named = plan.stops.filter((s) => names.has(s.name)).map((s) => s.name);
      console.log(`${seed}@15000: ${named.length} subway station(s) named after a campus core${named.length ? ` (${named.join(', ')})` : ''}`);
    }
  });

  it('a station at a campus core is named after it', () => {
    let atCore = 0;
    for (const [seed, p] of pipes) {
      const plan = planUnderground(seed, p, railRoutes(p.rail, p.transfers).stops);
      for (const s of plan.stops) {
        const core = p.universities.flatMap((u) => u.cores).find((k) => k.at.x === s.at.x && k.at.y === s.at.y);
        if (!core) continue;
        atCore++;
        if (s.name !== core.name) expect(plan.stops.some((o) => o.id !== s.id && o.name === core.name), `${seed} ${s.id} ${s.name}`).toBe(true);
      }
    }
    expect(atCore).toBeGreaterThan(0);
  });

  it('a campus never displaces a rail station', () => {
    for (const [seed, p] of pipes) {
      const rail = railRoutes(p.rail, p.transfers);
      const wg = buildWalkGraph(p.g);
      const served = (stops: { entrance: number }[]): Set<string> => {
        const at = new Set(stops.map((s) => s.entrance));
        return new Set(rail.stops.filter((r) => [...walkFrom(wg, r.entrance, INTERCHANGE_M).keys()].some((v) => at.has(v))).map((r) => r.id));
      };
      const without = served(planUnderground(seed, { ...p, universities: [] }, rail.stops).stops);
      const withC = served(planUnderground(seed, p, rail.stops).stops);
      for (const id of without) expect(withC.has(id), `${seed} rail stop ${id}`).toBe(true);
    }
  }, 60_000); // builds a city: slow under a full parallel run
});
