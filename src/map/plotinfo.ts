import type { Business, BuildingType, CampusUse, City, Plot } from '../model/types';

/** How each campus use is named in the building panel. */
export const CAMPUS_USE_LABEL: Record<CampusUse, string> = {
  main: 'Main building',
  department: 'Department',
  library: 'Library',
  union: "Students' union",
  sports: 'Sports centre',
  halls: 'Halls of residence',
};

/** Building types whose panel label is not just the capitalised type. */
const TYPE_LABEL: Partial<Record<BuildingType, string>> = { council: 'Council office', police: 'Police station' };

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');

const byPlot = new WeakMap<City, Map<string, Business[]>>();

/** A plot's businesses in unit order (the city's list is sorted by id, so this groups it once per city). */
export function businessesOf(city: City, plotId: string): Business[] {
  let m = byPlot.get(city);
  if (!m) {
    m = new Map();
    for (const b of city.businesses) { const l = m.get(b.plotId); if (l) l.push(b); else m.set(b.plotId, [b]); }
    for (const l of m.values()) l.sort((a, b) => a.unit - b.unit);
    byPlot.set(city, m);
  }
  return m.get(plotId) ?? [];
}

/** The building panel's rows: building, district, dwellings, business units and each business (name and trade); a campus building shows its use as the building and adds its university, departments and beds. */
export function plotRows(plot: Plot, city: City): [string, string][] {
  const d = city.districts[plot.districtId] ?? city.districts.find((x) => x.id === plot.districtId);
  const c = plot.campus;
  const rows: [string, string][] = [
    ['Building', c ? CAMPUS_USE_LABEL[c.use] : TYPE_LABEL[plot.type] ?? cap(plot.type)],
    ['District', d ? `${d.name} (${d.lean})` : 'Unknown'],
    ['Dwellings', String(plot.dwellings)],
    ['Business units', String(plot.businessUnits)],
  ];
  for (const b of businessesOf(city, plot.id)) rows.push(['Business', `${b.name} (${b.trade})`]);
  if (!c) return rows;
  const u = city.universities.find((x) => x.id === c.universityId);
  rows.push(['University', u ? u.name : 'Unknown']);
  if (c.departments.length > 0) rows.push(['Departments', c.departments.join(', ')]);
  if (c.use === 'halls') rows.push(['Beds', String(c.beds)]);
  return rows;
}
