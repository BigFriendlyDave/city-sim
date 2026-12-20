import { describe, it, expect } from 'vitest';
import { buildToPlots } from './helpers';
import { assignAddresses, formatAddress } from '../../src/gen/addressing';
import { dist, projectToPolyline } from '../../src/core/geom';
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
  it('a gap site mid-row consumes its slot: 2, (gap4), 6', () => {
    const st = street('x');
    const ps = [plot(st, -1, 0), plot(st, -1, 5, 5, 'gap_site'), plot(st, -1, 10)];
    for (let seed = 1; seed < 500; seed++) {
      const copy = ps.map((p) => ({ ...p, address: { ...p.address } }));
      assignAddresses(seed, [st], copy);
      if (st.skip13 || copy[0].type !== 'terrace' || copy[2].type !== 'terrace' || copy.some((p) => p.address.numberTo !== undefined)) continue;
      expect(copy.map((p) => p.address.number)).toEqual([2, undefined, 6]);
      expect(copy[1].id).toBe('x|gap4|-1');
      expect(copy[1].type).toBe('gap_site');
      return;
    }
    throw new Error('no clean seed');
  });
  it('the 1% lottery converts a plot to a vacant site that keeps its slot', () => {
    const st = street('y');
    for (let seed = 1; seed < 20000; seed++) {
      const ps = Array.from({ length: 40 }, (_, i) => plot(st, 1, i * 5));
      assignAddresses(seed, [st], ps);
      const conv = ps.map((p, i) => i).filter((i) => ps[i].type !== 'terrace');
      if (st.skip13 || conv.length !== 1 || ps.some((p) => p.address.numberTo !== undefined)) continue;
      const i = conv[0];
      expect(['gap_site', 'car_park']).toContain(ps[i].type);
      expect(ps[i].address.number).toBeUndefined();
      expect(ps[i].id).toBe(`y|gap${2 * i + 1}|1`);
      expect(ps[i].dwellings).toBe(0);
      if (i > 0 && i < 39) expect(ps[i + 1].address.number).toBe(2 * i + 3);
      for (let j = 0; j < 40; j++) if (j !== i) expect(ps[j].address.number).toBe(2 * j + 1);
      return;
    }
    throw new Error('no lottery seed');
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
    expect(streets.some((s) => s.skip13)).toBe(true);
    expect(plots.some((p) => p.type === 'gap_site' && p.address.number === undefined)).toBe(true);
  });

  it('skip13 streets show no 13, and some plot was bumped from 13 to 15', () => {
    let bumped = 0;
    for (const p of plots) {
      const st = sById.get(p.streetId)!;
      if (!st.skip13) continue;
      expect(p.address.number).not.toBe(13);
      expect(p.address.numberTo).not.toBe(13);
      if (p.side === 1 && (p.id.endsWith('|15|1') || p.id.endsWith('|gap15|1')) && 2 * Math.floor(p.s0 / st.scale) + 1 <= 13) bumped++;
    }
    expect(bumped).toBeGreaterThan(0);
  });

  it('odd plots lie left of travel and s0 grows away from the centre', () => {
    let checked = 0;
    const wrong: string[] = [];
    for (const p of shown) {
      if (p.type === 'station' || p.footprint.length < 4) continue;
      const st = sById.get(p.streetId)!;
      const m = { x: (p.footprint[0].x + p.footprint[1].x) / 2, y: (p.footprint[0].y + p.footprint[1].y) / 2 };
      const pr = projectToPolyline(st.line, m);
      if (pr.dist < 0.5) continue;
      checked++;
      if (pr.side !== (p.address.number! % 2 === 1 ? 1 : -1)) wrong.push(p.id);
    }
    // projection of a frontage midpoint can land on the wrong side at a sharp bend: tolerate 0.01 %
    expect(wrong.length / checked).toBeLessThan(1e-4);
    expect(checked).toBeGreaterThan(1000);
    let out = 0, tot = 0;
    for (const st of streets) {
      if (st.cls === 'motorway' || st.line.length < 2 || st.length < 200) continue;
      const a = dist(st.line[0], B.centre), b = dist(st.line[st.line.length - 1], B.centre);
      tot++; if (b >= a) out++;
    }
    expect(out / tot).toBeGreaterThan(0.9);
  });

  it('corner plots carry one address, on their own street', () => {
    const bad: string[] = [];
    const owner = new Map<string, string>();
    for (const p of plots) {
      if (p.type === 'station') continue;
      const c = { x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 };
      const near = B.g.nodesNear(c, 60).some((n) => B.g.degree(n) >= 3 && dist(B.g.nodes[n], c) < 40);
      if (near && p.address.street !== sById.get(p.streetId)!.name) bad.push(p.id);
      if (near && !p.id.startsWith(`${p.streetId}|`)) bad.push(p.id);
      // a corner plot is numbered on its own street only: its address never shows up in another street's rows
      if (near && p.address.number !== undefined) {
        const key = `${p.address.street}|${p.address.number}`;
        if (owner.has(key) && owner.get(key) !== p.streetId && sById.get(owner.get(key)!)!.name === p.address.street) bad.push(`dup ${key}`);
        owner.set(key, p.streetId);
      }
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

  it('no building name equals a street name ("Flat 3, Mackay Court" is never ambiguous)', () => {
    const streetNames = new Set(streets.map((s) => s.name));
    const clash = plots.filter((p) => p.address.name && streetNames.has(p.address.name)).map((p) => `${p.address.name} on ${p.address.street}`);
    expect(clash.slice(0, 5)).toEqual([]);
    expect(clash.length).toBe(0);
  });

  it('is stable: same ids on a second generation', () => {
    const again = buildToPlots(seed, size);
    assignAddresses(seed, again.streets, again.plots);
    expect(again.plots.map((p) => p.id)).toEqual(plots.map((p) => p.id));
  }, 60_000); // builds a city: slow under a full parallel run

  return { ms, plots };
}

describe('assignAddresses size 6000 seed 1', () => { cityChecks(6000, 1); });
describe('assignAddresses full size seed 1', () => {
  const r = cityChecks(15000, 1);
  it('runs within 1.5 s', () => { expect(r.ms).toBeLessThan(1500); });
}, 60000);
