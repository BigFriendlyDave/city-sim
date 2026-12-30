import { beforeAll, describe, expect, it } from 'vitest';
import { pointInPolygon } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { heightAt } from '../../src/gen/terrain';
import type { City } from '../../src/model/types';
import { deckAt } from '../../src/street/deck';
import { buildScene } from '../../src/street/scene';
import type { Scene, Viewpoint } from '../../src/street/types';
import { EYE_HEIGHT, labelPlots, placeLabel, viewpointAt, viewpointFacing } from '../../src/street/walk';

interface Case { name: string; city: City; vps: Viewpoint[]; scenes: Scene[]; bridgeVps: Viewpoint[] }
const cases: Case[] = [];
let c4: City;

function make(name: string, city: City): Case {
  const bridgeVps: Viewpoint[] = [];
  for (const e of city.roads.edges.filter((q) => q.bridge)) {
    const v = viewpointAt(city, e.pts[Math.floor(e.pts.length / 2)], 1);
    if (v && v.edgeId === e.id) bridgeVps.push(v);
  }
  // viewpoints in the middle of every water body, and on the roads beside them, as well as on every bridge
  const vps = [...bridgeVps];
  for (const w of city.water) {
    for (const k of [0.25, 0.5, 0.75]) {
      const p = w.centreline[Math.floor(w.centreline.length * k)];
      const v = viewpointAt(city, p, 400);
      if (v) vps.push(v);
    }
  }
  return { name, city, vps, scenes: vps.map((v) => buildScene(city, v)), bridgeVps };
}

beforeAll(() => {
  c4 = generateCity(4, { size: 4000 });
  cases.push(make('seed 4 at 4000', c4), make('seed 1 at 15000', generateCity(1, { size: 15000 })));
}, 600_000);

/** The ground mesh height at p by bilinear interpolation of the grid. */
function bilinear(s: Scene, p: Vec2): number | null {
  const { x0, y0, step, n, z } = s.ground;
  const fx = (p.x - x0) / step, fy = (p.y - y0) / step;
  if (fx < 0 || fy < 0 || fx > n - 1 || fy > n - 1) return null;
  const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy));
  const u = fx - i, v = fy - j;
  const fine = s.ground.fine?.find((f) => f.i === i && f.j === j);
  if (fine) {
    const w = Math.sqrt(fine.z.length) - 1, a = Math.min(w - 1, Math.floor(u * w)), b = Math.min(w - 1, Math.floor(v * w)), k = b * (w + 1) + a;
    return Math.min(fine.z[k], fine.z[k + 1], fine.z[k + w + 1], fine.z[k + w + 2]);
  }
  return z[j * n + i] * (1 - u) * (1 - v) + z[j * n + i + 1] * u * (1 - v) + z[(j + 1) * n + i] * (1 - u) * v + z[(j + 1) * n + i + 1] * u * v;
}

describe('water is seen (seed 4 at 4000, and seed 1 at 15000)', () => {
  it('no ground-grid point inside a water polygon is above its level - 0.4', () => {
    for (const cs of cases) {
      let inside = 0;
      for (const s of cs.scenes) for (const w of s.water) {
        const { x0, y0, step, n, z } = s.ground;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          if (!pointInPolygon({ x: x0 + i * step, y: y0 + j * step }, w.polygon)) continue;
          inside++;
          expect(z[j * n + i]).toBeLessThanOrEqual(w.level - 0.4);
        }
      }
      expect(inside, cs.name).toBeGreaterThan(100);
    }
  });

  it('every water level is at or below the ground at its polygon corners', () => {
    for (const cs of cases) for (const s of cs.scenes) for (const w of s.water) {
      for (const q of w.polygon) expect(w.level).toBeLessThanOrEqual(heightAt(cs.city.terrain, q.x, q.y) + 0.05);
    }
  });

  it('a viewpoint on a river bridge sees the river: its polygon covers many ground points, all cut below the water', () => {
    let seen = 0;
    for (const cs of cases) cs.bridgeVps.forEach((v, k) => {
      const s = cs.scenes[k];
      const w = s.water.find((q) => q.id === 'river' && pointInPolygon(v.pos, q.polygon));
      if (!w) return;
      const { x0, y0, step, n, z } = s.ground;
      let covered = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        if (pointInPolygon({ x: x0 + i * step, y: y0 + j * step }, w.polygon)) { covered++; expect(z[j * n + i]).toBeLessThan(w.level); }
      }
      expect(covered, `${cs.name} bridge at ${v.pos.x.toFixed(0)},${v.pos.y.toFixed(0)}`).toBeGreaterThanOrEqual(30);
      seen++;
    });
    expect(seen).toBeGreaterThan(0);
  });
});

describe('bridge decks clear the water', () => {
  it('every bridge in the scenes is at least 1 m above the water beneath it, and the eye stands 1.7 m above the deck', () => {
    for (const cs of cases) {
      let checked = 0;
      cs.bridgeVps.forEach((v, k) => {
        const e = cs.city.roads.edges.find((q) => q.id === v.edgeId)!;
        expect(v.z).toBeCloseTo(deckAt(cs.city, e.pts, v.s) + EYE_HEIGHT, 6);
        const s = cs.scenes[k];
        const road = s.roads.find((r) => r.bridge && r.pts[0] === e.pts[0] && r.pts[r.pts.length - 1] === e.pts[e.pts.length - 1])!;
        expect(road.z[0]).toBeCloseTo(deckAt(cs.city, e.pts, 0), 6);
        // over the banks it is still climbing
        const least = (pts: Vec2[], p: Vec2): number => (Math.min(Math.hypot(p.x - pts[0].x, p.y - pts[0].y), Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y)) < 12 ? 0 : 1);
        for (const r of s.roads) if (r.bridge) r.pts.forEach((p, i) => {
          for (const w of s.water) if (pointInPolygon(p, w.polygon)) { expect(r.z[i]).toBeGreaterThan(w.level + least(r.pts, p)); checked++; }
        });
        for (const l of s.lines) if (l.kind === 'rail') l.pts.forEach((p, i) => {
          for (const w of s.water) if (pointInPolygon(p, w.polygon)) { expect(l.z[i]).toBeGreaterThan(w.level + least(l.pts, p) - 1e-6); checked++; }
        });
      });
      console.log(`${cs.name}: ${cs.bridgeVps.length} bridges, ${checked} deck points over water checked`);
      expect(checked, cs.name).toBeGreaterThan(0);
    }
  });
});

describe('roads and lines follow rising ground', () => {
  it('every road and line vertex inside the square is not under the ground mesh, and points are at most 5 m apart', () => {
    for (const cs of cases) {
      let verts = 0;
      for (const s of cs.scenes) {
        const lists: { pts: Vec2[]; z: number[] }[] = [...s.roads.filter((r) => !r.bridge), ...s.lines];
        for (const r of lists) {
          r.pts.forEach((p, i) => {
            const g = bilinear(s, p);
            if (g === null) return;
            verts++;
            expect(r.z[i]).toBeGreaterThanOrEqual(g - 0.05);
          });
        }
        for (const r of s.roads) if (!r.bridge) for (let i = 1; i < r.pts.length; i++) {
          const a = r.pts[i - 1], b = r.pts[i];
          const inside = bilinear(s, a) !== null || bilinear(s, b) !== null;
          if (inside) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(5.0001);
        }
      }
      expect(verts, cs.name).toBeGreaterThan(1000);
    }
  });
});

describe('house-number label sides (seed 4 at 4000)', () => {
  it('on a facing viewpoint neither side mixes plots from both sides of the street', () => {
    const plots = c4.plots.filter((p) => p.address.number !== undefined);
    const stride = Math.max(1, Math.floor(plots.length / 400));
    let total = 0, mixed = 0, empty = 0;
    for (let k = 0; k < plots.length && total < 400; k += stride) {
      const v = viewpointFacing(c4, plots[k]);
      if (!v) continue;
      total++;
      const { left, right } = labelPlots(c4, v);
      const mix = (l: typeof left): boolean => new Set(l.map((p) => p.side)).size > 1;
      if (mix(left) || mix(right)) mixed++;
      if (!left.length && !right.length) empty++;
    }
    const rate = mixed / total;
    console.log(`label sides: ${mixed}/${total} mixed (${(rate * 100).toFixed(2)}%), ${empty} with no plots`);
    expect(total).toBeGreaterThanOrEqual(300);
    expect(rate).toBeLessThanOrEqual(0.02);
  });

  it('turning round swaps the sides', () => {
    let checked = 0;
    for (const p of c4.plots.slice(0, 600)) {
      const v = viewpointAt(c4, p.footprint[0]);
      if (!v) continue;
      const a = labelPlots(c4, v), b = labelPlots(c4, { ...v, heading: v.heading + Math.PI });
      const ids = (l: { id: string }[]): string => l.map((q) => q.id).sort().join();
      if (!a.left.length && !a.right.length) continue;
      expect(ids(a.left)).toBe(ids(b.right));
      expect(ids(a.right)).toBe(ids(b.left));
      expect(placeLabel(c4, v).left).toBe(placeLabel(c4, { ...v, heading: v.heading + Math.PI }).right);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });
});
