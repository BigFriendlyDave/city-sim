import { describe, it, expect } from 'vitest';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { assignUnits, residentsOf, subUnits } from '../../src/gen/units';
import type { Plot } from '../../src/model/types';

const run = (seed: number, size: number): Required<Pipeline> => runPipeline(seed, { size, until: 'units' }) as Required<Pipeline>;
const byType = (plots: Plot[], t: string): Plot[] => plots.filter((p) => p.type === t);

describe('units (size 6000, seed 1)', () => {
  const p = run(1, 6000);
  it('tenements: 3-5 floors x 2-3 doors, subUnits match dwellings and format', () => {
    const ts = byType(p.plots, 'tenement');
    expect(ts.length).toBeGreaterThan(50);
    for (const t of ts) {
      expect([6, 8, 9, 10, 12, 15]).toContain(t.dwellings);
      const su = subUnits(t);
      expect(su.length).toBe(t.dwellings);
      for (const s of su) expect(s).toMatch(/^\d\/\d$/);
      const floors = new Set(su.map((s) => s.split('/')[0]));
      const doors = new Set(su.map((s) => s.split('/')[1]));
      expect(floors.size).toBeGreaterThanOrEqual(3);
      expect(floors.size).toBeLessThanOrEqual(5);
      expect([2, 3]).toContain(doors.size);
      expect(su[0]).toBe('0/1');
      expect(t.address.subUnits).toEqual(su);
    }
  });
  it('houses hold exactly one dwelling', () => {
    for (const t of ['terrace', 'semi', 'detached', 'villa']) for (const q of byType(p.plots, t)) expect(q.dwellings).toBe(1);
  });
  it('towers hold 40-120, flats 4-24 with "Flat n" labels', () => {
    for (const q of byType(p.plots, 'tower')) { expect(q.dwellings).toBeGreaterThanOrEqual(40); expect(q.dwellings).toBeLessThanOrEqual(120); }
    for (const q of [...byType(p.plots, 'flats'), ...byType(p.plots, 'tower')]) {
      const su = subUnits(q);
      expect(su.length).toBe(q.dwellings);
      expect(su[0]).toBe('Flat 1');
      expect(su[su.length - 1]).toBe(`Flat ${q.dwellings}`);
    }
    for (const q of byType(p.plots, 'flats')) { expect(q.dwellings).toBeGreaterThanOrEqual(4); expect(q.dwellings).toBeLessThanOrEqual(24); }
  });
  it('shop_with_flats: one business unit, 2-6 flats; other types have no sub-units', () => {
    const s = byType(p.plots, 'shop_with_flats');
    expect(s.length).toBeGreaterThan(5);
    for (const q of s) { expect(q.businessUnits).toBe(1); expect(q.dwellings).toBeGreaterThanOrEqual(2); expect(q.dwellings).toBeLessThanOrEqual(6); }
    for (const q of p.plots) if (!['tenement', 'flats', 'tower'].includes(q.type)) expect(subUnits(q)).toEqual([]);
  });
  it('business units: shops, offices and works have them; homes, gaps and car parks do not', () => {
    for (const q of byType(p.plots, 'shop')) expect(q.businessUnits).toBe(1);
    for (const q of byType(p.plots, 'office')) expect(q.businessUnits).toBeGreaterThanOrEqual(1);
    for (const q of [...byType(p.plots, 'industrial'), ...byType(p.plots, 'warehouse')]) expect(q.businessUnits).toBe(1);
    for (const t of ['terrace', 'semi', 'detached', 'villa', 'tenement', 'flats', 'tower', 'gap_site', 'car_park']) {
      for (const q of byType(p.plots, t)) { expect(q.businessUnits).toBe(0); if (t === 'gap_site' || t === 'car_park') expect(q.dwellings).toBe(0); }
    }
  });
  it('is deterministic and idempotent', () => {
    const copy = p.plots.map((q) => ({ ...q, address: { ...q.address } }));
    assignUnits(1, copy, 725_000, (6000 / 15000) ** 2);
    assignUnits(1, copy, 725_000, (6000 / 15000) ** 2);
    const again = p.plots.map((q) => ({ ...q, address: { ...q.address } }));
    assignUnits(1, again, 725_000, (6000 / 15000) ** 2);
    expect(copy.map((q) => q.dwellings)).toEqual(again.map((q) => q.dwellings));
  });
});

// Slow: six full-size cities, each built once and shared by every assertion on that seed.
describe('calibration at full size', () => {
  // Only plots and districts are kept, and each seed's entry is dropped after its last test.
  const cache = new Map<number, Pick<Required<Pipeline>, 'plots' | 'districts'>>();
  const city = (seed: number): Pick<Required<Pipeline>, 'plots' | 'districts'> => {
    if (!cache.has(seed)) { const q = run(seed, 15000); cache.set(seed, { plots: q.plots, districts: q.districts }); }
    return cache.get(seed)!;
  };
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${seed}: residents in band for seeds 1-6 (650k-800k), plots >= 148,000, levers in range`, () => {
      const q = city(seed);
      const residents = residentsOf(q.plots);
      console.log(`seed ${seed}: plots ${q.plots.length}, dwellings ${q.plots.reduce((a, x) => a + x.dwellings, 0)}, residents ${Math.round(residents)}`);
      expect(residents).toBeGreaterThanOrEqual(650_000);
      expect(residents).toBeLessThanOrEqual(800_000);
      // 148,000 since the large employers (hospitals, depots, academies...) took ground that held ~600 small plots; seed 6 was 150,357 before
      expect(q.plots.length).toBeGreaterThanOrEqual(148_000);
      for (const x of q.plots) {
        if (['terrace', 'semi', 'detached', 'villa'].includes(x.type)) expect(x.dwellings).toBe(1);
        if (x.type === 'tenement') { expect(x.dwellings).toBeGreaterThanOrEqual(6); expect(x.dwellings).toBeLessThanOrEqual(15); }
        if (x.type === 'flats') { expect(x.dwellings).toBeGreaterThanOrEqual(4); expect(x.dwellings).toBeLessThanOrEqual(24); }
        if (x.type === 'tower') { expect(x.dwellings).toBeGreaterThanOrEqual(40); expect(x.dwellings).toBeLessThanOrEqual(120); }
      }
      // the terrace-area floor must not wipe out the villas
      const villa = q.districts.filter((d) => d.type === 'villa').reduce((a, d) => a + d.area, 0) / 1e6;
      console.log(`seed ${seed}: villa land ${villa.toFixed(1)} km2`);
      expect(villa).toBeGreaterThanOrEqual(10);
      if (seed > 3) cache.delete(seed);
    }, 120_000);
    if (seed <= 3) {
      it(`seed ${seed}: calibration moves residents closer to 725k than the uncalibrated start`, () => {
        const q = city(seed);
        const plots = q.plots.map((x) => ({ ...x, address: { ...x.address } }));
        assignUnits(seed, plots, 725_000, 1, 0);
        const before = residentsOf(plots), after = residentsOf(q.plots);
        console.log(`seed ${seed}: residents before calibration ${Math.round(before)}, after ${Math.round(after)}`);
        expect(Math.abs(after - 725_000)).toBeLessThan(Math.abs(before - 725_000));
        cache.delete(seed);
      }, 120_000);
    }
  }
}, 600_000);
