import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { plotRows } from '../../src/map/plotinfo';
import type { City, Plot } from '../../src/model/types';

let city: City;
beforeAll(() => { city = generateCity(7, { size: 3000 }); }, 60000);

const keys = (rows: [string, string][]): string[] => rows.map((r) => r[0]);
const value = (rows: [string, string][], k: string): string | undefined => rows.find((r) => r[0] === k)?.[1];

describe('plotRows', () => {
  it('a department: its university, use (as the building) and departments', () => {
    const p = city.plots.find((q) => q.campus?.use === 'department' && q.campus.departments.length >= 2)
      ?? city.plots.find((q) => q.campus?.use === 'department')!;
    const rows = plotRows(p, city);
    const uni = city.universities.find((u) => u.id === p.campus!.universityId)!;
    expect(value(rows, 'University')).toBe(uni.name);
    expect(value(rows, 'Departments')).toBe(p.campus!.departments.join(', '));
    expect(value(rows, 'Building')).toBe('Department');
    expect(keys(rows)).not.toContain('Beds');
    // the use is shown once, as the building
    expect(keys(rows)).not.toContain('Use');
    // today's rows are kept
    for (const k of ['Building', 'District', 'Dwellings', 'Business units']) expect(keys(rows)).toContain(k);
  });

  it('halls: beds, and no departments', () => {
    const p = city.plots.find((q) => q.campus?.use === 'halls')!;
    const rows = plotRows(p, city);
    expect(value(rows, 'Building')).toBe('Halls of residence');
    expect(value(rows, 'Beds')).toBe(String(p.campus!.beds));
    expect(keys(rows)).not.toContain('Departments');
  });

  it('each use has its own name', () => {
    const seen = new Map<string, string>();
    for (const p of city.plots) if (p.campus) seen.set(p.campus.use, value(plotRows(p, city), 'Building')!);
    expect(Object.fromEntries(seen)).toMatchObject({ main: 'Main building', library: 'Library', union: "Students' union", sports: 'Sports centre' });
  });

  it('an ordinary plot: today\'s rows only', () => {
    const p = city.plots.find((q) => !q.campus && q.type === 'tenement')!;
    const rows = plotRows(p, city);
    expect(keys(rows)).toEqual(['Building', 'District', 'Dwellings', 'Business units']);
    expect(value(rows, 'Building')).toBe('Tenement');
    expect(value(rows, 'Dwellings')).toBe(String(p.dwellings));
  });
});

describe('plotRows for large employers', () => {
  it('labels the new building types', () => {
    const label = (type: Plot['type']): string | undefined => {
      const p = city.plots.find((q) => q.type === type) ?? city.plots[0];
      return value(plotRows({ ...p, type }, city), 'Building');
    };
    expect(label('hospital')).toBe('Hospital');
    expect(label('council')).toBe('Council office');
    expect(label('police')).toBe('Police station');
    expect(label('fire_station')).toBe('Fire station');
    expect(label('bus_depot')).toBe('Bus depot');
    expect(label('rail_depot')).toBe('Rail depot');
  });
});

describe('plotRows businesses', () => {
  it('a shop lists its business as Business / Name (trade)', () => {
    const p = city.plots.find((q) => q.type === 'shop')!;
    const b = city.businesses.find((x) => x.plotId === p.id)!;
    const rows = plotRows(p, city);
    expect(rows.filter((r) => r[0] === 'Business')).toEqual([['Business', `${b.name} (${b.trade})`]]);
  });

  it('an office with several units lists each', () => {
    const p = city.plots.find((q) => q.type === 'office' && q.businessUnits >= 3)!;
    expect(p).toBeDefined();
    const rows = plotRows(p, city).filter((r) => r[0] === 'Business');
    expect(rows.map((r) => r[1])).toEqual(city.businesses.filter((x) => x.plotId === p.id).map((b) => `${b.name} (${b.trade})`));
    expect(rows.length).toBe(p.businessUnits);
  });
});

describe('plotRows for station entrances', () => {
  const c = generateCity(4, { size: 4000 });
  it('a host lists the station among its businesses', () => {
    const p = c.plots.find((q) => q.entrance && q.type === 'tenement')!;
    const rows = plotRows(p, c);
    expect(value(rows, 'Building')).toBe('Tenement');
    expect(rows).toContainEqual(['Business', expect.stringMatching(new RegExp(`^${p.address.name} \\((subway|railway) station\\)$`))]);
  });

  it('an own building is an underground entrance with its station', () => {
    const p = c.plots.find((q) => q.type === 'underground_entrance')!;
    const rows = plotRows(p, c);
    expect(value(rows, 'Building')).toBe('Underground entrance');
    expect(rows.filter((r) => r[0] === 'Business').length).toBe(1);
  });
});
