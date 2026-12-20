import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { RoadGraph } from '../../src/gen/roadgraph';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads } from '../../src/gen/mainroads';
import { buildMotorways } from '../../src/gen/motorways';
import { buildRail } from '../../src/gen/rail';
import { buildDistricts } from '../../src/gen/districts';
import { dist, pointInPolygon } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

function build(seed: number, size: number) {
  const t = generateTerrain(seed, size);
  const w = generateWater(seed, t);
  const { centre, gridAngle, gridPolygon } = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, centre, gridAngle, g, w.isOpenWater);
  buildMainRoads(seed, t, w, centre, g, gridPolygon);
  buildMotorways(seed, t, w, gridPolygon, g);
  const rail = buildRail(seed, t, w, centre, gridPolygon, g);
  const r = buildDistricts(seed, t, w, g, rail, centre, gridPolygon);
  return { size, t, w, g, rail, centre, gridPolygon, ...r };
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * k, y: a.y + dy * k });
}
const polyDist = (p: Vec2, pts: Vec2[]): number => {
  let m = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) m = Math.min(m, segDist(p, pts[i], pts[i + 1]));
  return m;
};
const cellPt = (c: number, W: number): Vec2 => ({ x: ((c % W) + 0.5) * 50, y: (Math.floor(c / W) + 0.5) * 50 });

describe('districts', () => {
  for (const seed of [1, 2, 3]) {
    describe(`seed ${seed} full size`, () => {
      const b = build(seed, 15000);
      const W = 300;
      it('count, coverage, centre', () => {
        expect(b.districts.length).toBeGreaterThanOrEqual(40);
        expect(b.districts.length).toBeLessThanOrEqual(80);
        const seen = new Int32Array(W * W);
        for (const d of b.districts) for (const c of d.cells) seen[c]++;
        for (let c = 0; c < W * W; c++) {
          const p = cellPt(c, W);
          const water = b.w.isWater(p.x, p.y);
          expect(seen[c]).toBe(water ? 0 : 1);
          expect(b.districtAt(p.x, p.y) >= 0).toBe(!water);
          if (!water) expect(b.districts[b.districtAt(p.x, p.y)].cells).toContain(c);
        }
        const dc = b.districts[b.districtAt(b.centre.x, b.centre.y)];
        expect(dc.type).toBe('centre');
        expect(dc.lean).toBe('business');
        expect(b.districtAt(-5, 10)).toBe(-1);
        // the far edge (x == size) is in the last cell; beyond it is outside
        expect(b.districtAt(15000, 10)).toBe(b.districtAt(14999, 10));
        expect(b.districtAt(10, 15000)).toBe(b.districtAt(10, 14999));
        expect(b.districtAt(15001, 10)).toBe(-1);
      }, 60000);
      it('areas 0.5-6 km2 except centre; lean share', () => {
        for (const d of b.districts) {
          expect(d.area).toBe(d.cells.length * 2500);
          if (d.type !== 'centre') {
            expect(d.area).toBeGreaterThanOrEqual(0.5e6);
            expect(d.area).toBeLessThanOrEqual(6e6);
          }
          expect(d.polygon.length).toBeGreaterThanOrEqual(4);
        }
        const total = b.districts.reduce((s, d) => s + d.area, 0);
        const biz = b.districts.filter((d) => d.lean === 'business').reduce((s, d) => s + d.area, 0);
        expect(biz / total).toBeGreaterThanOrEqual(0.2);
        expect(biz / total).toBeLessThanOrEqual(0.35);
      });
      it('distance pattern and water adjacency', () => {
        const mean = (types: string[]): number => {
          const ds = b.districts.filter((d) => types.includes(d.type));
          let s = 0;
          for (const d of ds) {
            let x = 0, y = 0;
            for (const c of d.cells) { const p = cellPt(c, W); x += p.x; y += p.y; }
            s += dist({ x: x / d.cells.length, y: y / d.cells.length }, b.centre);
          }
          return ds.length ? s / ds.length : NaN;
        };
        const ten = mean(['tenement']), mid = mean(['terrace', 'villa']), out = mean(['scheme', 'estate']);
        expect(ten).toBeLessThan(mid);
        expect(mid).toBeLessThan(out);
        const river = b.w.bodies.filter((x) => x.kind === 'river');
        const docks = b.w.bodies.filter((x) => x.kind === 'dock');
        for (const d of b.districts) {
          if (d.type === 'docks') {
            const ok = d.cells.some((c) => {
              const p = cellPt(c, W);
              return docks.some((k) => pointInPolygon(p, k.polygon) || polyDist(p, k.polygon.concat([k.polygon[0]])) <= 150) ||
                (p.x < 0.4 * b.size && river.some((r) => polyDist(p, r.centreline) <= 400));
            });
            expect(ok).toBe(true);
          }
          if (d.type === 'industrial') {
            const n = d.cells.filter((c) => {
              const p = cellPt(c, W);
              return river.some((r) => polyDist(p, r.centreline) <= 600) ||
                b.rail.edges.some((e) => polyDist(p, e.pts) <= 600);
            }).length;
            expect(n / d.cells.length).toBeGreaterThanOrEqual(0.3);
          }
        }
      }, 120000);
      it('has a close-in tenement ring', () => {
        const nTen = b.districts.filter((d) => d.type === 'tenement').length;
        expect(nTen).toBeGreaterThanOrEqual(5);
        let inner = 0, ten = 0, ind = 0;
        for (const d of b.districts) {
          if (d.type === 'centre') continue;
          for (const c of d.cells) {
            const p = cellPt(c, W);
            if (dist(p, b.centre) >= 3000) continue;
            inner++;
            if (d.type === 'tenement') ten++;
            if (d.type === 'industrial') ind++;
          }
        }
        expect(ten / inner).toBeGreaterThanOrEqual(0.45);
        expect(ind / inner).toBeLessThanOrEqual(0.3);
      });
      it('is deterministic', () => {
        const b2 = build(seed, 15000);
        expect(b2.districts).toEqual(b.districts);
        for (let i = 0; i < 400; i++) {
          const x = (i * 37.3) % 15000, y = (i * 91.7) % 15000;
          expect(b2.districtAt(x, y)).toBe(b.districtAt(x, y));
        }
      }, 120000);
    });
  }
  it('size 4000 does not throw', () => {
    const b = build(1, 4000);
    expect(b.districts.length).toBeGreaterThan(0);
  }, 60_000); // builds a city: slow under a full parallel run
});
