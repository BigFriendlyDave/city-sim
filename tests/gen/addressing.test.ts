import { describe, it, expect } from 'vitest';
import { buildToPlots } from './helpers';
import { assignAddresses, formatAddress } from '../../src/gen/addressing';
import { dist } from '../../src/core/geom';
import type { BuildingType, Plot, Street } from '../../src/model/types';

function street(id: string, scale = 5): Street {
  return { id, name: 'Test Street', word: 'Street', edgeIds: [], line: [{ x: 0, y: 0 }, { x: 500, y: 0 }], length: 500, cls: 'local', districtId: 0, scale, skip13: false };
}
let k = 0;
function plot(st: Street, side: 1 | -1, s0: number, w = 5, type: BuildingType = 'terrace'): Plot {
  return {
    id: `tmp${k++}`, streetId: st.id, side, s0, s1: s0 + w, footprint: [], districtId: 0, type,
    address: { street: st.name }, dwellings: 1, businessUnits: 0, seed: 0,
  };
}
/** Numbers on one side after addressing, with the gap lottery and skip13 switched off by picking a seed-free path. */
function run(plots: Plot[], st: Street): void {
  // Find a seed where the street has no skip13 and no residential plot turned into a gap site.
  for (let seed = 1; seed < 500; seed++) {
    const copy = plots.map((p) => ({ ...p, address: { ...p.address } }));
    assignAddresses(seed, [st], copy);
    if (!st.skip13 && copy.every((p, i) => p.type === plots[i].type && !(p.address.numberTo !== undefined))) {
      plots.forEach((p, i) => { p.address = copy[i].address; p.id = copy[i].id; });
      return;
    }
  }
  throw new Error('no clean seed');
}
const nums = (ps: Plot[]): (number | undefined)[] => ps.map((p) => p.address.number);

describe('assignAddresses synthetic', () => {
  it('odd side: 1,3,5 then a new block at s0=60 gives 25', () => {
    const st = street('a');
    const ps = [plot(st, 1, 0), plot(st, 1, 6), plot(st, 1, 12), plot(st, 1, 60)];
    run(ps, st);
    expect(nums(ps)).toEqual([1, 3, 5, 25]);
  });
  it('even side gap between blocks leaves 6 and 8 unused', () => {
    const st = street('b');
    const ps = [plot(st, -1, 0), plot(st, -1, 6), plot(st, -1, 21)];
    run(ps, st);
    const n = nums(ps);
    expect(n).toEqual([2, 4, 10]);
    expect(n).not.toContain(6);
  });
  it('gap inside one block: 2,4,6,10 (no 8)', () => {
    const st = street('c');
    const ps = [plot(st, -1, 0), plot(st, -1, 6), plot(st, -1, 12), plot(st, -1, 23)];
    run(ps, st);
    expect(nums(ps)).toEqual([2, 4, 6, 10]);
  });
  it('ties in s0 are broken by id, ids derive from address, stations are name only', () => {
    const st = street('d');
    const a = plot(st, 1, 0), b = plot(st, 1, 0);
    const stn = plot(st, 1, 100, 30, 'station');
    stn.address.name = 'Dalmuir Station';
    const ps = [b, a, stn];
    run(ps, st);
    expect(a.address.number).toBe(1);
    expect(b.address.number).toBe(3);
    expect(a.id).toBe('d|1|1');
    expect(stn.id).toBe('d|Dalmuir Station|1');
    expect(stn.address.number).toBeUndefined();
    expect(formatAddress(stn)).toBe('Dalmuir Station');
  });
  it('skip13 never yields 13', () => {
    for (let seed = 1; seed < 300; seed++) {
      const st = street('e');
      const ps = Array.from({ length: 10 }, (_, i) => plot(st, 1, i * 10, 10));
      assignAddresses(seed, [st], ps);
      if (st.skip13) {
        const n = ps.map((p) => p.address.number);
        expect(n).not.toContain(13);
        expect(n.filter((x) => x !== undefined).length).toBeGreaterThan(5);
        return;
      }
    }
    throw new Error('no skip13 seed');
  });
});

describe('formatAddress', () => {
  const st = street('f');
  it('formats the documented shapes', () => {
    const p = plot(st, 1, 0);
    p.address = { street: 'Hamilton Street', number: 45 };
    expect(formatAddress(p)).toBe('45 Hamilton Street');
    expect(formatAddress(p, '2/1')).toBe('2/1, 45 Hamilton Street');
    p.address = { street: 'Kelvin Court', number: 3 };
    expect(formatAddress(p, 'Flat 12')).toBe('Flat 12, 3 Kelvin Court');
    p.address = { street: 'Mill Brae', number: 12, numberTo: 14 };
    expect(formatAddress(p)).toBe('12–14 Mill Brae');
    p.address = { street: 'Dock Street', number: 3, name: 'Wharf House' };
    expect(formatAddress(p)).toBe('Wharf House, 3 Dock Street');
  });
});

function cityChecks(size: number, seed: number) {
  const B = buildToPlots(seed, size);
  const t0 = performance.now();
  assignAddresses(seed, B.streets, B.plots);
  const ms = performance.now() - t0;
  const { streets, plots } = B;
  const sById = new Map(streets.map((s) => [s.id, s]));
  const shown = plots.filter((p) => p.address.number !== undefined);

  it('parity, ascending order, no repeated address, unique ids', () => {
    const bad: string[] = [];
    const rows = new Map<string, Plot[]>();
    for (const p of shown) {
      const key = `${p.streetId}|${p.side}`;
      let r = rows.get(key); if (!r) { r = []; rows.set(key, r); } r.push(p);
      if ((p.address.number! % 2 === 1) !== (p.side === 1)) bad.push(`parity ${p.id}`);
      if (p.address.numberTo !== undefined && p.address.numberTo !== p.address.number! + 2) bad.push(`range ${p.id}`);
    }
    for (const r of rows.values()) {
      r.sort((a, b) => a.s0 - b.s0 || (a.id < b.id ? -1 : 1));
      for (let i = 1; i < r.length; i++) {
        const lo = r[i - 1].address.numberTo ?? r[i - 1].address.number!;
        if (r[i].address.number! <= lo) bad.push(`order ${r[i].id}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    const seen = new Set<string>();
    const dup: string[] = [];
    for (const p of plots) {
      if (p.type === 'gap_site' || p.type === 'car_park') continue;
      const f = formatAddress(p);
      if (seen.has(f)) dup.push(f);
      seen.add(f);
    }
    expect(dup.slice(0, 5)).toEqual([]);
    expect(new Set(plots.map((p) => p.id)).size).toBe(plots.length);
    expect(plots.every((p) => !p.id.startsWith('tmp'))).toBe(true);
  });

  it('most long streets have a missing number; some merged plot; some skip13 street lacks 13', () => {
    const rows = new Map<string, number[]>();
    for (const p of shown) {
      const key = `${p.streetId}|${p.side}`;
      let r = rows.get(key); if (!r) { r = []; rows.set(key, r); }
      r.push(p.address.number!);
      if (p.address.numberTo !== undefined) r.push(p.address.numberTo);
    }
    let long = 0, gappy = 0;
    for (const s of streets) {
      if (s.length <= 300) continue;
      let any = false, has = false;
      for (const sd of [1, -1]) {
        const r = rows.get(`${s.id}|${sd}`);
        if (!r || r.length < 2) continue;
        has = true;
        const set = new Set(r);
        const lo = Math.min(...r), hi = Math.max(...r);
        for (let n = lo; n <= hi; n += 2) if (!set.has(n)) { any = true; break; }
      }
      if (has) { long++; if (any) gappy++; }
    }
    expect(gappy / long).toBeGreaterThanOrEqual(0.5);
    expect(shown.some((p) => p.address.numberTo !== undefined)).toBe(true);
    const ok = streets.some((s) => {
      if (!s.skip13) return false;
      const r = rows.get(`${s.id}|1`);
      return !!r && r.includes(11) && r.includes(15) && !r.includes(13);
    });
    expect(ok).toBe(true);
    expect(plots.some((p) => p.type === 'gap_site' && p.address.number === undefined)).toBe(true);
  });

  it('corner plots carry one address, on their own street', () => {
    const bad: string[] = [];
    for (const p of plots) {
      if (p.type === 'station') continue;
      const c = { x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 };
      const near = B.g.nodesNear(c, 60).some((n) => B.g.degree(n) >= 3 && dist(B.g.nodes[n], c) < 40);
      if (near && p.address.street !== sById.get(p.streetId)!.name) bad.push(p.id);
      if (near && !p.id.startsWith(`${p.streetId}|`)) bad.push(p.id);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('named buildings: stations, schools, churches, centres, towers, big offices', () => {
    for (const p of plots) {
      if (['station', 'school', 'church', 'shopping_centre', 'tower'].includes(p.type) || (p.type === 'office' && p.s1 - p.s0 >= 40)) {
        expect(p.address.name, p.id).toBeTruthy();
      }
      if (['school', 'church', 'shopping_centre', 'station'].includes(p.type)) expect(p.address.number).toBeUndefined();
    }
  });

  it('is stable: same ids on a second generation', () => {
    const again = buildToPlots(seed, size);
    assignAddresses(seed, again.streets, again.plots);
    expect(again.plots.map((p) => p.id)).toEqual(plots.map((p) => p.id));
  });

  it('timing', () => { console.log(`assignAddresses size ${size}: ${ms.toFixed(0)} ms, ${plots.length} plots`); });
  return { ms, plots };
}

describe('assignAddresses size 6000 seed 1', () => { cityChecks(6000, 1); });
describe('assignAddresses full size seed 1', () => {
  const r = cityChecks(15000, 1);
  it('runs within 0.5 s', () => { expect(r.ms).toBeLessThan(500); });
}, 60000);
