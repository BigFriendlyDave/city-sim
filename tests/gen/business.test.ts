import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity, runPipeline } from '../../src/gen/city';
import { buildBusinesses, sizeRange, stationName } from '../../src/gen/business';
import { DISTRIBUTION_TRADES, INDUSTRIAL_TRADES, OFFICE_TRADES, RETAIL_TRADES } from '../../src/gen/businessdata';
import { isReal } from '../../src/gen/names';
import { hashCity } from '../../src/core/hash';
import type { Business, City, Plot } from '../../src/model/types';

const expectedCount = (plots: Plot[]): number => {
  let n = 0;
  for (const p of plots) {
    if (p.type === 'university') n += 1;
    else if (p.type === 'school' || p.type === 'church') n += 1;
    else if (!p.campus) n += p.businessUnits;
  }
  return n;
};

const RANGE: Record<string, [number, number]> = {
  shop: [2, 10], office: [8, 80], industrial: [15, 120], warehouse: [10, 80], shopping: [4, 30], station: [3, 40],
  church: [1, 4], hospital: [1500, 3500], police: [50, 150], fire: [25, 60], depot: [150, 400],
};
const CAMPUS_RANGE: Record<string, [number, number]> = { main: [200, 400], department: [60, 200], library: [25, 60], union: [15, 40], sports: [10, 30], halls: [5, 15] };

function checkCity(c: City): void {
  const bs = c.businesses;
  expect(bs.length).toBe(expectedCount(c.plots));
  expect(new Set(bs.map((b) => b.id)).size).toBe(bs.length);
  expect(bs.map((b) => b.id)).toEqual(bs.map((b) => b.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  const plotById = new Map(c.plots.map((p) => [p.id, p]));
  const repeats = new Map<string, number>();
  for (const b of bs) {
    const p = plotById.get(b.plotId)!;
    expect(p, b.id).toBeDefined();
    expect(b.id).toBe(`${b.plotId}#${b.unit}`);
    expect(isReal(b.name), b.name).toBe(false);
    repeats.set(`${b.name}|${b.trade}`, (repeats.get(`${b.name}|${b.trade}`) ?? 0) + 1);
    if (b.kind === 'shop' || b.kind === 'shopping') expect(RETAIL_TRADES, b.trade).toContain(b.trade);
    if (b.kind === 'office') expect(OFFICE_TRADES, b.trade).toContain(b.trade);
    if (b.kind === 'industrial' || b.kind === 'warehouse') expect([...INDUSTRIAL_TRADES, ...DISTRIBUTION_TRADES], b.trade).toContain(b.trade);
    let r = RANGE[b.kind];
    if (b.kind === 'school') r = /Academy$/.test(b.name) ? [70, 120] : [20, 40];
    if (b.kind === 'council') r = b.name === 'City Chambers' ? [600, 1000] : [40, 150];
    if (b.kind === 'university') r = CAMPUS_RANGE[p.campus!.use];
    if (p.entrance) r = [3, 8];
    expect(r, b.kind).toBeDefined();
    expect(b.size, `${b.name} ${b.kind}`).toBeGreaterThanOrEqual(r[0]);
    expect(b.size, `${b.name} ${b.kind}`).toBeLessThanOrEqual(r[1]);
  }
  let rep = 0;
  for (const n of repeats.values()) if (n > 1) rep += n - 1;
  expect(rep / bs.length).toBeLessThanOrEqual(0.02);
}

describe('buildBusinesses', () => {
  let big: City;
  beforeAll(() => { big = generateCity(1, { size: 15000 }); }, 120_000);

  it('seed 1 at 15000: counts, retail/office/industrial trades, names and sizes', () => {
    checkCity(big);
    for (const k of ['shop', 'office', 'industrial', 'warehouse', 'shopping', 'station', 'school', 'church', 'university', 'hospital', 'council', 'police', 'fire', 'depot']) {
      expect(big.businesses.some((b) => b.kind === k), k).toBe(true);
    }
  }, 120_000);

  it('the shopping centre has 30 distinct names', () => {
    const p = big.plots.find((q) => q.type === 'shopping_centre')!;
    const names = big.businesses.filter((b) => b.plotId === p.id).map((b) => b.name);
    expect(names.length).toBe(30);
    expect(new Set(names).size).toBe(30);
  }, 120_000);

  it('buildings are named for themselves', () => {
    const p = big.plots.find((q) => q.type === 'school' && /Primary School$/.test(q.address.name ?? ''))!;
    const b = big.businesses.find((x) => x.plotId === p.id)!;
    expect(b).toMatchObject({ name: p.address.name, trade: 'primary school', kind: 'school', unit: 0 });
    const pol = big.plots.find((q) => q.type === 'police')!;
    expect(big.businesses.find((x) => x.plotId === pol.id)).toMatchObject({ name: pol.address.name, trade: 'police station' });
    // halls of residence have no business
    for (const h of big.plots.filter((q) => q.type === 'halls')) expect(big.businesses.some((x) => x.plotId === h.id)).toBe(false);
  }, 120_000);

  it('is stable across two builds', () => {
    const again = buildBusinesses(big.seed, big.plots, big.streets, big.shopping, big.name, runPipeline(big.seed, { size: big.size, until: 'names' }).drawn);
    expect(again).toEqual(big.businesses);
  }, 120_000);

  it.each([1, 2, 3])('seed %i at 4000', (seed) => {
    checkCity(generateCity(seed, { size: 4000 }));
  }, 120_000);

  it('every station entrance has exactly one business, the station, with 3-8 staff', () => {
    const entrances = big.plots.filter((p) => p.entrance);
    expect(entrances.length).toBeGreaterThan(0);
    expect(entrances.some((p) => p.type === 'shop_with_flats')).toBe(true);
    expect(entrances.some((p) => p.entrance!.line === 'rail')).toBe(true);
    for (const p of entrances) {
      const own = big.businesses.filter((b) => b.plotId === p.id);
      expect(own.length, p.id).toBe(1);
      const sub = p.entrance!.line === 'subway';
      expect(own[0], p.id).toMatchObject({ unit: 0, kind: 'station', trade: sub ? 'subway station' : 'railway station', name: p.address.name });
      expect(own[0].name).toMatch(sub ? / subway station$/ : /( Station| Central)$/);
      if (!sub) expect(stationName(own[0].name)).toBe(own[0].name);
      expect(own[0].size).toBeGreaterThanOrEqual(3);
      expect(own[0].size).toBeLessThanOrEqual(8);
      expect(sizeRange(own[0], p)).toEqual([3, 8]);
    }
    const surface = big.plots.find((p) => p.type === 'station')!;
    expect(sizeRange(big.businesses.find((b) => b.plotId === surface.id)!, surface)).toEqual([3, 40]);
  }, 120_000);

  it('hashCity changes when a business changes', () => {
    const c = generateCity(3, { size: 3000 });
    const h = hashCity(c);
    const b: Business = c.businesses[0];
    const mutate = (what: string, f: () => void, undo: () => void): void => {
      f();
      expect(hashCity(c), what).not.toBe(h);
      undo();
      expect(hashCity(c), `${what} undone`).toBe(h);
    };
    const name = b.name, trade = b.trade, size = b.size;
    mutate('business name', () => { b.name = `${name}x`; }, () => { b.name = name; });
    mutate('business trade', () => { b.trade = `${trade}x`; }, () => { b.trade = trade; });
    mutate('business size', () => { b.size += 1; }, () => { b.size = size; });
    const last = c.businesses[c.businesses.length - 1];
    mutate('business removed', () => { c.businesses.pop(); }, () => { c.businesses.push(last); });
  }, 120_000);
});
