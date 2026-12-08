import { describe, it, expect } from 'vitest';
import { generateTerrain, heightAt, slopeAt } from '../../src/gen/terrain';
import { hashNumbers } from '../../src/core/hash';
import { dcos, dsin } from '../../src/core/dmath';

const SIZE = 15000;
const t = generateTerrain(1, SIZE);

describe('terrain', () => {
  it('has the expected grid', () => {
    expect(t.cell).toBe(25);
    expect(t.w).toBe(601);
    expect(t.h).toBe(601);
    expect(t.height.length).toBe(601 * 601);
    expect(t.riverLineY.length).toBe(601);
  });

  it('keeps heights in [0,160]', () => {
    let lo = Infinity, hi = -Infinity;
    for (const v of t.height) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(160);
  });

  it('has a valley: river line is at least 20 m below ground 1.5 km either side', () => {
    let river = 0, off = 0, n = 0;
    for (let i = 0; i < t.w; i++) {
      const y = t.riverLineY[i], x = i * t.cell;
      river += heightAt(t, x, y);
      off += (heightAt(t, x, y - 1500) + heightAt(t, x, y + 1500)) / 2;
      n++;
    }
    expect(off / n - river / n).toBeGreaterThanOrEqual(20);
  });

  it('keeps riverLineY within 0.45..0.65 of size', () => {
    for (const y of t.riverLineY) {
      expect(y).toBeGreaterThanOrEqual(0.45 * SIZE);
      expect(y).toBeLessThanOrEqual(0.65 * SIZE);
    }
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
      const col = Math.round(d.x / t.cell);
      expect(Math.abs(d.y - t.riverLineY[col])).toBeGreaterThan(400);
    }
  });

  it('is deterministic and seed-dependent', () => {
    const a = generateTerrain(1, SIZE), b = generateTerrain(1, SIZE), c = generateTerrain(2, SIZE);
    expect(hashNumbers(a.height)).toBe(hashNumbers(b.height));
    expect(hashNumbers(a.height)).not.toBe(hashNumbers(c.height));
  });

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
