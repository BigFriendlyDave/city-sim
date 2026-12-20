import { describe, it, expect } from 'vitest';
import { generateTerrain, heightAt, slopeAt } from '../../src/gen/terrain';
import { floorLevelAt, makeRiverFrame } from '../../src/gen/riverframe';
import { hashNumbers } from '../../src/core/hash';
import { dcos, dsin } from '../../src/core/dmath';
import { polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Terrain } from '../../src/model/types';

const SIZE = 15000;
const t = generateTerrain(1, SIZE);

describe('terrain', () => {
  it('has the expected grid', () => {
    expect(t.cell).toBe(25);
    expect(t.w).toBe(601);
    expect(t.h).toBe(601);
    expect(t.height.length).toBe(601 * 601);
    expect(t.courses.size).toBe(SIZE);
    expect(t.courses.courses[0].id).toBe('river');
  });

  it('keeps heights in [0,160]', () => {
    let lo = Infinity, hi = -Infinity;
    for (const v of t.height) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(160);
  });

  it('has at least 30 elongated drumlins', () => {
    const ds = t.debug!.drumlins;
    expect(ds.length).toBeGreaterThanOrEqual(40);
    expect(ds.length).toBeLessThanOrEqual(70);
    let elongated = 0;
    for (const d of ds) {
      const ca = dcos(d.angle), sa = dsin(d.angle);
      const c = heightAt(t, d.x, d.y);
      const along = (heightAt(t, d.x + 300 * ca, d.y + 300 * sa) + heightAt(t, d.x - 300 * ca, d.y - 300 * sa)) / 2;
      const across = (heightAt(t, d.x - 300 * sa, d.y + 300 * ca) + heightAt(t, d.x + 300 * sa, d.y - 300 * ca)) / 2;
      // the crest falls away less along the long axis than across it
      if (c - along < c - across) elongated++;
    }
    expect(elongated).toBeGreaterThanOrEqual(30);
  });

  it('drumlins run WNW-ESE (east-and-south) with brief ranges', () => {
    const DEG = Math.PI / 180;
    for (const d of t.debug!.drumlins) {
      const a = d.angle / DEG;
      expect(dsin(d.angle) / dcos(d.angle)).toBeGreaterThan(0);
      expect(a).toBeGreaterThanOrEqual(12 - 1e-9);
      expect(a).toBeLessThanOrEqual(28 + 1e-9);
      expect(d.len).toBeGreaterThanOrEqual(600);
      expect(d.len).toBeLessThanOrEqual(1200);
      expect(d.wid).toBeGreaterThanOrEqual(250);
      expect(d.wid).toBeLessThanOrEqual(450);
    }
  });

  it('is deterministic and seed-dependent', () => {
    const a = generateTerrain(1, SIZE), b = generateTerrain(1, SIZE), c = generateTerrain(2, SIZE);
    expect(hashNumbers(a.height)).toBe(hashNumbers(b.height));
    expect(hashNumbers(a.height)).not.toBe(hashNumbers(c.height));
  }, 60_000); // builds a city: slow under a full parallel run

  it('heightAt is bilinear and slopeAt is sane', () => {
    expect(heightAt(t, 100 * 25, 200 * 25)).toBeCloseTo(t.height[200 * 601 + 100], 4);
    const mid = heightAt(t, 2512.5, 5000);
    const lo = Math.min(heightAt(t, 2500, 5000), heightAt(t, 2525, 5000));
    const hi = Math.max(heightAt(t, 2500, 5000), heightAt(t, 2525, 5000));
    expect(mid).toBeGreaterThanOrEqual(lo - 1e-6);
    expect(mid).toBeLessThanOrEqual(hi + 1e-6);
    expect(slopeAt(t, 7000, 3000)).toBeGreaterThanOrEqual(0);
    expect(slopeAt(t, 7000, 3000)).toBeLessThan(1);
  });

  it('generates full size quickly', () => {
    const t0 = performance.now();
    generateTerrain(7, SIZE);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

// ---- valleys carved along the river courses ----

const CASES: [number, number][] = [
  ...[1, 2, 3, 4, 5, 6].map((seed): [number, number] => [seed, 15000]),
  ...[1, 2, 3, 4].map((seed): [number, number] => [seed, 4000]),
  // Pittsburgh-like (none of the above are): three floors meet at the confluence
  [12, 15000], [8, 6000],
];
const terrains = new Map<string, Terrain>();
const terrainOf = (seed: number, size: number): Terrain => {
  const key = `${seed}/${size}`;
  if (!terrains.has(key)) terrains.set(key, generateTerrain(seed, size));
  return terrains.get(key)!;
};
const PITTSBURGH: [number, number][] = [[12, 15000], [8, 6000]];
const inMap = (p: { x: number; y: number }, size: number): boolean => p.x >= 0 && p.y >= 0 && p.x <= size && p.y <= size;

describe('valleys along the courses', () => {
  it('the Pittsburgh-like cases are Pittsburgh-like', () => {
    for (const [seed, size] of PITTSBURGH) expect(terrainOf(seed, size).courses.kind).toBe('pittsburgh');
  });

  it('floor falls monotonically along each course', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      for (const c of t.courses.courses) {
        const L = polylineLength(c.pts);
        let prev = Infinity;
        for (let s = 0; s <= L + 1e-9; s += 25) {
          const v = floorLevelAt(t, c.id, Math.min(s, L));
          expect(v, `seed ${seed} size ${size} ${c.id} s ${s}`).toBeLessThanOrEqual(prev + 1e-9);
          prev = v;
        }
      }
    }
  });

  it('total main fall in [15, 25] m', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      const L = polylineLength(t.courses.courses[0].pts);
      const fall = floorLevelAt(t, 'river', 0) - floorLevelAt(t, 'river', L);
      expect(fall, `seed ${seed} size ${size}`).toBeGreaterThanOrEqual(15);
      expect(fall, `seed ${seed} size ${size}`).toBeLessThanOrEqual(25);
      expect(fall).toBeCloseTo(t.courses.fall, 6);
    }
  });

  it('main floor has flatter and steeper reaches: steepest / flattest 1 km gradient >= 3', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      const L = polylineLength(t.courses.courses[0].pts);
      const mean = t.courses.fall / L;
      let lo = Infinity, hi = 0, segLo = Infinity, segHi = 0;
      for (let s = 0; s + 1000 <= L; s += 50) {
        const g = (floorLevelAt(t, 'river', s) - floorLevelAt(t, 'river', s + 1000)) / 1000;
        lo = Math.min(lo, g); hi = Math.max(hi, g);
      }
      for (let s = 0; s + 25 <= L; s += 25) {
        const g = (floorLevelAt(t, 'river', s) - floorLevelAt(t, 'river', s + 25)) / 25;
        segLo = Math.min(segLo, g); segHi = Math.max(segHi, g);
      }
      const tag = `seed ${seed} size ${size}`;
      expect(hi / lo, tag).toBeGreaterThanOrEqual(3);
      expect(segLo / mean, tag).toBeLessThanOrEqual(0.4);
      expect(segHi / mean, tag).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('terrain within halfWidth of a course is within 1 m of floorLevelAt', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      for (const c of t.courses.courses) {
        const f = makeRiverFrame(c.pts, t.courses.cityNormalSign);
        for (let s = 0; s <= f.length; s += 100) {
          const p = f.pointAt(s), n = f.normalAt(s), floor = floorLevelAt(t, c.id, s);
          for (const o of [0, 0.5, -0.5, 0.9, -0.9]) {
            const q = { x: p.x + n.x * o * c.halfWidth, y: p.y + n.y * o * c.halfWidth };
            if (!inMap(q, size)) continue;
            expect(Math.abs(heightAt(t, q.x, q.y) - floor), `seed ${seed} size ${size} ${c.id} s ${s} off ${o}`).toBeLessThanOrEqual(1);
          }
        }
      }
    }
  });

  it('sides rise (samples on another valley\'s floor are skipped)', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      const k = Math.min(1, size / 15000);
      for (const c of t.courses.courses) {
        const f = makeRiverFrame(c.pts, t.courses.cityNormalSign);
        let n = 0, ok = 0, tried = 0;
        for (let s = 0; s <= f.length; s += 100) {
          const p = f.pointAt(s), nn = f.normalAt(s), floor = floorLevelAt(t, c.id, s);
          for (const side of [1, -1]) {
            const off = side * (c.halfWidth + 1500 * k);
            const q = { x: p.x + nn.x * off, y: p.y + nn.y * off };
            if (!inMap(q, size)) continue;
            tried++;
            // only this valley's own side: skip points on (or within 450 m x k of) another course's floor
            if (t.courses.courses.some((o) => o !== c && projectToPolyline(o.pts, q).dist < o.halfWidth + 450 * k)) continue;
            n++;
            if (heightAt(t, q.x, q.y) >= floor + 15) ok++;
          }
        }
        // the skip must not hollow the test out. A tributary runs its last 1-2 km x k beside the main floor, so its
        // side samples there sit on the main valley's lower side: at least 40% of the in-map samples are judged
        // (main courses: half)
        const minJudged = c.id === 'river' || c.id === 'river-b' ? 0.5 : 0.4;
        expect(n / tried, `seed ${seed} size ${size} ${c.id} samples judged`).toBeGreaterThanOrEqual(minJudged);
        expect(ok / n, `seed ${seed} size ${size} ${c.id}`).toBeGreaterThanOrEqual(0.8);
      }
    }
  });

  it('tributary floor meets main floor at the join', () => {
    let joins = 0;
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      for (const c of t.courses.courses) {
        if (c.joinS === undefined) continue;
        joins++;
        const main = floorLevelAt(t, 'river', c.joinS);
        const L = polylineLength(c.pts);
        expect(Math.abs(floorLevelAt(t, c.id, L) - main), `seed ${seed} size ${size} ${c.id}`).toBeLessThanOrEqual(0.5);
        const m = c.pts[c.pts.length - 1];
        expect(Math.abs(heightAt(t, m.x, m.y) - main), `seed ${seed} size ${size} ${c.id} terrain`).toBeLessThanOrEqual(0.5);
      }
    }
    expect(joins).toBeGreaterThan(0);
  });

  it('no drumlin centre within valley halfWidth + 400 m of any course', () => {
    for (const [seed, size] of CASES) {
      const t = terrainOf(seed, size);
      for (const d of t.debug!.drumlins) {
        for (const c of t.courses.courses) {
          expect(projectToPolyline(c.pts, d).dist, `seed ${seed} size ${size} ${c.id}`).toBeGreaterThan(c.halfWidth + 400);
        }
      }
    }
  });
});
