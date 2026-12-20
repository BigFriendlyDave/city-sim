import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { plotRows } from '../../src/map/plotinfo';
import type { City } from '../../src/model/types';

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
