import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { subUnits } from '../../src/gen/units';
import { buildPopulation } from '../../src/people/population';
import { staffOf } from '../../src/people/work';
import { personId } from '../../src/people/register';
import { jobTitle, TITLES, neighbours, personCard, residentsOfPlot, searchPeople, staffList } from '../../src/people/query';
import { INDUSTRIAL_TRADES, DISTRIBUTION_TRADES, OFFICE_TRADES, RETAIL_TRADES } from '../../src/gen/businessdata';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';

let city: City;
let pop: Population;
beforeAll(() => {
  city = generateCity(2, { size: 3000 });
  pop = buildPopulation(city);
}, 120_000);

const indexOfId = (id: string): number => {
  for (let i = 0; i < pop.count; i++) if (personId(city, pop, i) === id) return i;
  return -1;
};

describe('residentsOfPlot', () => {
  it('lists every dwelling of a tenement in subUnits order', () => {
    const t = city.plots.find((p) => p.type === 'tenement' && p.dwellings >= 6)!;
    const groups = residentsOfPlot(city, pop, t.id);
    const units = subUnits(t);
    expect(groups.length).toBe(units.length);
    groups.forEach((g, k) => expect(g.label.startsWith(`${units[k]}, `)).toBe(true));
    expect(groups.reduce((s, g) => s + g.people.length, 0)).toBeGreaterThan(units.length / 2);
    for (const g of groups) for (const q of g.people) expect(q.id.startsWith(`${t.id}.`)).toBe(true);
  });
  it('a house has one group without a flat prefix; unknown plots give nothing', () => {
    const h = city.plots.find((p) => (p.type === 'terrace' || p.type === 'semi') && p.dwellings === 1)!;
    const g = residentsOfPlot(city, pop, h.id);
    expect(g.length).toBe(1);
    expect(g[0].people.length).toBeGreaterThan(0);
    expect(residentsOfPlot(city, pop, 'nope')).toEqual([]);
  });
});

describe('personCard', () => {
  it('round-trips ids and returns null for unknown ones', () => {
    for (let i = 0; i < pop.count; i += 211) {
      const c = personCard(city, pop, personId(city, pop, i))!;
      expect(c.id).toBe(personId(city, pop, i));
      expect(c.age).toBe(pop.age[i]);
      expect(c.household.some((h) => h.id === c.id)).toBe(false);
    }
    expect(personCard(city, pop, 'nope.0.0')).toBeNull();
  });
  it('relatives are on real plots and list the person back', () => {
    const plotIds = new Set(city.plots.map((p) => p.id));
    let seen = 0;
    for (let i = 0; i < pop.count && seen < 60; i += 7) {
      const c = personCard(city, pop, personId(city, pop, i))!;
      for (const r of c.relatives) {
        seen++;
        expect(plotIds.has(r.plotId)).toBe(true);
        expect(r.label.length).toBeGreaterThan(0);
        const back = personCard(city, pop, r.id)!;
        expect(back.relatives.some((x) => x.id === c.id)).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(10);
  });
  it('workers have a job, pupils and students a place of study', () => {
    let w = 0, p = 0, s = 0;
    for (let i = 0; i < pop.count && (!w || !p || !s); i++) {
      const c = personCard(city, pop, personId(city, pop, i))!;
      if (c.occupation === 'worker' && !w) { w++; expect(c.work!.jobTitle.length).toBeGreaterThan(0); expect(c.work!.plotId.length).toBeGreaterThan(0); expect(c.workmates).toBeGreaterThanOrEqual(0); }
      if (c.occupation === 'pupil' && !p) { p++; expect(c.study!.name.length).toBeGreaterThan(0); }
      if (c.occupation === 'student' && !s) {
        s++;
        const u = city.universities.map((x) => x.name);
        expect(u).toContain(c.study!.name);
      }
    }
    expect(w && p && s).toBeTruthy();
  });
});

describe('campus workplaces', () => {
  it('a worker at a university main building sees the university name with the building', () => {
    const pix = new Map(city.plots.map((p, i) => [p.id, i]));
    let seen = 0;
    city.businesses.forEach((b, bi) => {
      const pl = city.plots[pix.get(b.plotId)!];
      if (b.kind !== 'university' || pl.campus?.use !== 'main' || seen >= 3) return;
      const u = city.universities.find((x) => x.id === pl.campus!.universityId)!;
      const i = staffOf(pop, bi)[0];
      const card = personCard(city, pop, personId(city, pop, i))!;
      expect(card.work!.university).toBe(u.name);
      expect(card.work!.name).toBe(b.name);
      seen++;
    });
    expect(seen).toBeGreaterThan(0);
    // off campus there is no university
    const shop = city.businesses.findIndex((b) => b.kind === 'shop');
    expect(personCard(city, pop, personId(city, pop, staffOf(pop, shop)[0]))!.work!.university).toBeUndefined();
  });
});

describe('staffList', () => {
  it('total equals staffOf and the list respects the limit', () => {
    let checked = 0;
    for (let b = 0; b < city.businesses.length && checked < 25; b += 13) {
      const l = staffList(city, pop, city.businesses[b].id, 5);
      expect(l.total).toBe(staffOf(pop, b).length);
      expect(l.people.length).toBe(Math.min(5, l.total));
      for (const q of l.people) expect(q.jobTitle.length).toBeGreaterThan(0);
      checked++;
    }
    expect(staffList(city, pop, 'nope#0', 5)).toEqual({ total: 0, people: [] });
  });
});

describe('job titles', () => {
  it('every trade maps to at least one title', () => {
    const trades = [...RETAIL_TRADES, ...OFFICE_TRADES, ...INDUSTRIAL_TRADES, ...DISTRIBUTION_TRADES,
      'railway station', 'subway station', 'primary school', 'secondary school', 'church', 'university', 'university department', 'library',
      "students' union", 'sports centre', 'halls of residence', 'hospital', 'council office', 'police station', 'fire station', 'bus depot', 'rail depot'];
    for (const t of trades) expect(TITLES[t]?.length, t).toBeGreaterThan(0);
    for (const b of city.businesses) expect(TITLES[b.trade]?.length, b.trade).toBeGreaterThan(0);
  });
  it('subway station staff have their own titles', () => {
    expect(TITLES['subway station']).toEqual(['ticket clerk', 'platform assistant', 'station manager']);
  });
  it('every station entrance has at least one member of staff', () => {
    const entrances = city.plots.filter((p) => p.entrance);
    expect(entrances.length).toBeGreaterThan(0);
    for (const p of entrances) expect(staffList(city, pop, `${p.id}#0`, 10).total, p.id).toBeGreaterThanOrEqual(1);
  });
  it('is deterministic and older staff are managers more often', () => {
    expect(jobTitle('solicitors', 'x.0.1', 5, 30)).toBe(jobTitle('solicitors', 'x.0.1', 5, 30));
    const mgr = (rank: number): number => { let n = 0; for (let i = 0; i < 400; i++) if (/manager|partner|head|senior|chief|principal/i.test(jobTitle('solicitors', `p${i}.0.0`, rank, 30))) n++; return n; };
    expect(mgr(2)).toBeGreaterThan(mgr(27));
    expect(jobTitle('fire station', 'a.0.0', 0, 20)).toBe('station commander');
    expect(jobTitle('fire station', 'a.0.0', 0, 1)).toBe('station commander');
  });
  it('the single top post goes to the oldest only: one head teacher per school, one station commander per fire station', () => {
    let schools = 0, stations = 0;
    city.businesses.forEach((b, bi) => {
      const top = b.trade === 'primary school' || b.trade === 'secondary school' ? 'head teacher' : b.trade === 'fire station' ? 'station commander' : '';
      if (!top) return;
      if (top === 'head teacher') schools++; else stations++;
      const l = staffList(city, pop, b.id, 100_000);
      expect(l.people.length).toBe(l.total);
      expect(l.people.filter((q) => q.jobTitle === top).length, `${b.name} (${l.total} staff)`).toBe(1);
      const oldest = Math.max(...staffOf(pop, bi).map((i) => pop.age[i]));
      const head = l.people.find((q) => q.jobTitle === top)!;
      expect(personCard(city, pop, head.id)!.age).toBe(oldest);
      expect(personCard(city, pop, head.id)!.work!.jobTitle).toBe(top);
    });
    expect(schools).toBeGreaterThan(0);
    expect(stations).toBeGreaterThan(0);
  });
});

describe('neighbours', () => {
  it('are on the same plot or the next plots along the same street side, at most 30, never the household', () => {
    let found = 0;
    for (let i = 0; i < pop.count && found < 20; i += 97) {
      const id = personId(city, pop, i);
      const c = personCard(city, pop, id)!;
      const ns = neighbours(city, pop, id);
      expect(ns.length).toBeLessThanOrEqual(30);
      const hh = new Set(c.household.map((h) => h.id));
      const home = city.plots.find((p) => p.id === c.home.plotId)!;
      for (const n of ns) {
        expect(n.id).not.toBe(id);
        expect(hh.has(n.id)).toBe(false);
        const np = city.plots.find((p) => p.id === n.id.split('.').slice(0, -2).join('.'))!;
        expect(np.streetId).toBe(home.streetId);
        expect(np.side).toBe(home.side);
      }
      if (ns.length) found++;
    }
    expect(found).toBeGreaterThan(5);
    expect(neighbours(city, pop, 'nope.0.0')).toEqual([]);
  });
});

describe('searchPeople', () => {
  it('finds names starting with the query, sorted by name then id, limited', () => {
    const res = searchPeople(city, pop, 'mac', 10);
    expect(res.length).toBeGreaterThan(0);
    expect(res.length).toBeLessThanOrEqual(10);
    for (const r of res) {
      const i = indexOfId(r.id);
      const [given, surname] = r.label.split(',')[0].split(' ');
      expect(given.toLowerCase().startsWith('mac') || surname.toLowerCase().startsWith('mac')).toBe(true);
      expect(city.plots.some((p) => p.id === r.plotId)).toBe(true);
      expect(i).toBeGreaterThanOrEqual(0);
    }
    const keys = res.map((r) => [r.label.split(',')[0], r.id] as const);
    const sorted = [...keys].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    expect(keys).toEqual(sorted);
    expect(searchPeople(city, pop, 'MAC', 10)).toEqual(res);
    expect(searchPeople(city, pop, '', 10)).toEqual([]);
  });
  it('a full name finds that person', () => {
    const c = personCard(city, pop, personId(city, pop, 1234))!;
    const res = searchPeople(city, pop, c.name, 50);
    expect(res.some((r) => r.id === c.id)).toBe(true);
  });
});
