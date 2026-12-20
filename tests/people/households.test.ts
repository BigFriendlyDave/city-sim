import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { residentsOf } from '../../src/gen/units';
import { buildHouseholds } from '../../src/people/households';
import { peopleAt, personId, personName } from '../../src/people/register';
import { GIVEN_NAMES, SURNAMES_P, decadeOf } from '../../src/people/peoplenames';
import { ROLES, OCCUPATIONS } from '../../src/people/types';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';

const roleIx = (r: string): number => ROLES.indexOf(r as never);
const R = { head: roleIx('head'), partner: roleIx('partner'), child: roleIx('child'), student: roleIx('student') };

let city: City;
let pop: Population;
const small = new Map<number, { city: City; pop: Population }>();

beforeAll(() => {
  city = generateCity(1, { size: 15000 });
  pop = buildHouseholds(city, 1);
  for (const s of [1, 2, 3]) { const c = generateCity(s, { size: 4000 }); small.set(s, { city: c, pop: buildHouseholds(c, s) }); }
}, 300_000);

/** [first person, one past last] for every dwelling of every plot. */
function* dwellings(c: City, p: Population): Generator<{ plot: number; d: number; from: number; to: number }> {
  for (let pi = 0; pi < c.plots.length; pi++)
    for (let d = 0; d < c.plots[pi].dwellings; d++) {
      const k = p.homeKey[pi] + d;
      yield { plot: pi, d, from: p.homeStart[k], to: p.homeStart[k + 1] };
    }
}

describe('households', () => {
  it('head count is within 3% of the estimate; every dwelling holds 1-8 people', () => {
    const est = residentsOf(city.plots);
    expect(Math.abs(pop.count - est) / est).toBeLessThan(0.03);
    for (const { from, to } of dwellings(city, pop)) { expect(to - from).toBeGreaterThanOrEqual(1); expect(to - from).toBeLessThanOrEqual(8); }
  });

  it('columns are consistent and Task 4 columns are initialised', () => {
    expect(pop.work.length).toBe(pop.count);
    expect(pop.work.every((v) => v === -1) && pop.study.every((v) => v === -1)).toBe(true);
    expect(pop.relStart.length).toBe(pop.count + 1);
    expect(pop.relTo.length).toBe(0);
    expect(pop.homeStart[pop.homeStart.length - 1]).toBe(pop.count);
    for (let i = 0; i < pop.count; i++) { expect(pop.occupation[i]).toBeLessThan(OCCUPATIONS.length); if (i > 500) break; }
  });

  it('hall beds hold one student aged 17-30 each, no children', () => {
    let halls = 0;
    city.plots.forEach((p, pi) => {
      if (p.type !== 'halls') return;
      halls++;
      const people = peopleAt(pop, pi).flatMap((h) => h.people);
      expect(people.length).toBe(p.campus!.beds);
      for (const i of people) {
        expect(pop.role[i]).toBe(R.student);
        expect(pop.age[i]).toBeGreaterThanOrEqual(17);
        expect(pop.age[i]).toBeLessThanOrEqual(30);
        expect(OCCUPATIONS[pop.occupation[i]]).toBe('student');
      }
      expect(peopleAt(pop, pi).every((h) => h.people.length <= 5)).toBe(true);
    });
    expect(halls).toBeGreaterThan(0);
  });

  it('mean household size by building type', () => {
    const sum = new Map<string, [number, number]>();
    for (const { plot, from, to } of dwellings(city, pop)) {
      const t = city.plots[plot].type;
      const e = sum.get(t) ?? [0, 0];
      e[0] += to - from; e[1]++; sum.set(t, e);
    }
    const mean = (...ts: string[]): number => { let a = 0, b = 0; for (const t of ts) { const e = sum.get(t); if (e) { a += e[0]; b += e[1]; } } return a / b; };
    expect(mean('tenement')).toBeGreaterThan(1.6); expect(mean('tenement')).toBeLessThan(2.3);
    expect(mean('flats')).toBeGreaterThan(1.6); expect(mean('flats')).toBeLessThan(2.3);
    expect(mean('tower')).toBeGreaterThan(1.8); expect(mean('tower')).toBeLessThan(2.6);
    expect(mean('terrace', 'semi')).toBeGreaterThan(2.3); expect(mean('terrace', 'semi')).toBeLessThan(3.2);
    expect(mean('detached', 'villa')).toBeGreaterThan(2.4); expect(mean('detached', 'villa')).toBeLessThan(3.4);
  });

  it('schemes and estates have more single-parent households than villa districts', () => {
    const share = (types: string[]): number => {
      let sp = 0, all = 0;
      for (const { plot, from, to } of dwellings(city, pop)) {
        const dt = city.districts.find((d) => d.id === city.plots[plot].districtId)!.type;
        if (!types.includes(dt) || city.plots[plot].type === 'halls') continue;
        all++;
        let kids = false, partner = false;
        for (let i = from; i < to; i++) { if (pop.role[i] === R.child) kids = true; if (pop.role[i] === R.partner) partner = true; }
        if (kids && !partner) sp++;
      }
      return sp / Math.max(1, all);
    };
    const villaShare = share(['villa']);
    expect(share(['scheme', 'estate'])).toBeGreaterThan(villaShare);
  });

  it('children are 16+ years younger than head and partner; every household has an adult', () => {
    for (const { plot, from, to } of [...dwellings(city, pop)]) {
      if (city.plots[plot].type === 'halls') continue;
      let oldest = 0, youngestParent = 255;
      for (let i = from; i < to; i++) {
        if (pop.age[i] > oldest) oldest = pop.age[i];
        if (pop.role[i] === R.head || pop.role[i] === R.partner) youngestParent = Math.min(youngestParent, pop.age[i]);
      }
      expect(oldest).toBeGreaterThanOrEqual(17);
      for (let i = from; i < to; i++) if (pop.role[i] === R.child) expect(youngestParent - pop.age[i]).toBeGreaterThanOrEqual(16);
    }
  });

  it('age pyramid', () => {
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < pop.count; i++) { const g = pop.age[i]; if (g <= 15) a++; else if (g <= 64) b++; else c++; }
    expect(a / pop.count).toBeGreaterThan(0.14); expect(a / pop.count).toBeLessThan(0.22);
    expect(b / pop.count).toBeGreaterThan(0.60); expect(b / pop.count).toBeLessThan(0.72);
    expect(c / pop.count).toBeGreaterThan(0.14); expect(c / pop.count).toBeLessThan(0.24);
  });

  it('ages are smooth: for ages 5-80 no age holds more than 1.6x the mean of its neighbours at +-1 and +-2 years', () => {
    const h = new Array<number>(256).fill(0);
    for (let i = 0; i < pop.count; i++) h[pop.age[i]]++;
    for (let a = 5; a <= 80; a++) {
      const around = (h[a - 2] + h[a - 1] + h[a + 1] + h[a + 2]) / 4;
      expect(h[a], `age ${a}: ${h[a]} vs ${around}`).toBeLessThanOrEqual(1.6 * around);
    }
  });

  it('adult children up to 24 live at home', () => {
    let adultKids = 0;
    for (let i = 0; i < pop.count; i++) if (pop.role[i] === R.child) { expect(pop.age[i]).toBeLessThanOrEqual(24); if (pop.age[i] >= 18) adultKids++; }
    expect(adultKids).toBeGreaterThan(0);
  });

  it('occupation follows age', () => {
    for (let i = 0; i < pop.count; i++) {
      const o = OCCUPATIONS[pop.occupation[i]], a = pop.age[i];
      if (pop.role[i] === R.student) { expect(o).toBe('student'); continue; }
      expect(o).toBe(a < 5 ? 'infant' : a < 18 ? 'pupil' : a >= 67 ? 'retired' : 'worker');
    }
  });
});

describe('names', () => {
  it('surnames are spread out and plentiful', () => {
    expect(SURNAMES_P.length).toBeGreaterThanOrEqual(400);
    expect(new Set(SURNAMES_P).size).toBe(SURNAMES_P.length);
    const counts = new Map<number, number>();
    for (let i = 0; i < pop.count; i++) counts.set(pop.surname[i], (counts.get(pop.surname[i]) ?? 0) + 1);
    expect(counts.size).toBeGreaterThanOrEqual(300);
    expect(Math.max(...counts.values()) / pop.count).toBeLessThan(0.025);
  });

  it('given names vary by birth decade', () => {
    const top = (lo: number, hi: number): number => {
      const c = new Map<number, number>();
      for (let i = 0; i < pop.count; i++) if (pop.age[i] >= lo && pop.age[i] <= hi) c.set(pop.given[i], (c.get(pop.given[i]) ?? 0) + 1);
      return [...c.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
    };
    expect(GIVEN_NAMES[top(70, 120)]).not.toBe(GIVEN_NAMES[top(0, 9)]);
  });

  it('no given name dominates: the commonest is under 12% of its birth decade and sex (cohorts of 1000+)', () => {
    const counts = new Map<number, Map<number, number>>();
    for (let i = 0; i < pop.count; i++) {
      const k = decadeOf(pop.age[i]) * 2 + pop.sex[i];
      const m = counts.get(k) ?? new Map<number, number>();
      m.set(pop.given[i], (m.get(pop.given[i]) ?? 0) + 1);
      counts.set(k, m);
    }
    let cohorts = 0;
    for (const [k, m] of counts) {
      let total = 0, top = 0;
      for (const c of m.values()) { total += c; top = Math.max(top, c); }
      if (total < 1000) continue;
      cohorts++;
      expect(top / total, `decade ${k >> 1} sex ${k & 1}`).toBeLessThan(0.12);
    }
    expect(cohorts).toBeGreaterThanOrEqual(18);
  });

  it('children share a surname with a parent', () => {
    let kids = 0, shared = 0;
    for (const { from, to } of dwellings(city, pop)) {
      const sn = new Set<number>();
      for (let i = from; i < to; i++) if (pop.role[i] === R.head || pop.role[i] === R.partner) sn.add(pop.surname[i]);
      for (let i = from; i < to; i++) if (pop.role[i] === R.child) { kids++; if (sn.has(pop.surname[i])) shared++; }
    }
    expect(kids).toBeGreaterThan(1000);
    expect(shared / kids).toBeGreaterThanOrEqual(0.95);
  });

  it('personName joins given name and surname', () => {
    expect(personName(pop, 0)).toBe(`${GIVEN_NAMES[pop.given[0]]} ${SURNAMES_P[pop.surname[0]]}`);
  });
});

describe('ids and lookup', () => {
  it('person ids are unique and follow plot.dwelling.member', () => {
    const ids = new Set<string>();
    for (let i = 0; i < pop.count; i++) ids.add(personId(city, pop, i));
    expect(ids.size).toBe(pop.count);
    const i = Math.floor(pop.count / 2);
    expect(personId(city, pop, i)).toBe(`${city.plots[pop.plot[i]].id}.${pop.dwelling[i]}.${pop.member[i]}`);
  });

  it('peopleAt returns exactly the people of a plot', () => {
    const pi = pop.plot[Math.floor(pop.count / 3)];
    const got = peopleAt(pop, pi).flatMap((h) => h.people);
    const want: number[] = [];
    for (let i = 0; i < pop.count; i++) if (pop.plot[i] === pi) want.push(i);
    expect(got).toEqual(want);
    expect(peopleAt(pop, -1)).toEqual([]);
  });
});

describe('determinism and small maps', () => {
  it('two builds are equal', () => {
    const again = buildHouseholds(small.get(1)!.city, 1);
    const base = small.get(1)!.pop;
    for (const k of ['plot', 'dwelling', 'member', 'sex', 'age', 'role', 'given', 'surname', 'occupation', 'homeStart', 'homeKey'] as const)
      expect(again[k], k).toEqual(base[k]);
  });

  for (const s of [1, 2, 3]) {
    it(`seed ${s} at 4000: counts, bounds and no children in halls`, () => {
      const { city: c, pop: p } = small.get(s)!;
      const est = residentsOf(c.plots);
      expect(Math.abs(p.count - est) / est).toBeLessThan(0.03);
      for (const { from, to } of dwellings(c, p)) { expect(to - from).toBeGreaterThanOrEqual(1); expect(to - from).toBeLessThanOrEqual(8); }
      for (let i = 0; i < p.count; i++) if (c.plots[p.plot[i]].type === 'halls') expect(p.role[i]).toBe(R.student);
    });
  }

  it('buildHouseholds at full size is fast', () => {
    let best = Infinity;
    for (let k = 0; k < 2; k++) { const t = performance.now(); buildHouseholds(city, 1); best = Math.min(best, performance.now() - t); }
    expect(best).toBeLessThan(1500);
  }, 60_000);
});
