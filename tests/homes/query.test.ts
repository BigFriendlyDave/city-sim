import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import { residentsOfPlot } from '../../src/people/query';
import { personId } from '../../src/people/register';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';
import { planHome } from '../../src/homes/plan';
import { homeView, parseHomeArg } from '../../src/homes/query';

let city: City;
let pop: Population;

beforeAll(() => {
  city = generateCity(2, { size: 3000 });
  pop = buildPopulation(city);
}, 120_000);

const occupied = (pi: number, d: number): boolean => {
  const k = pop.homeKey[pi] + d;
  return pop.homeStart[k + 1] > pop.homeStart[k];
};

describe('homeView', () => {
  it('a tenement flat: its label, residents and plan', () => {
    const pi = city.plots.findIndex((p, i) => p.type === 'tenement' && p.dwellings > 2 && occupied(i, 2));
    expect(pi).toBeGreaterThanOrEqual(0);
    const plot = city.plots[pi];
    const v = homeView(city, pop, plot.id, 2)!;
    expect(v).not.toBeNull();
    const group = residentsOfPlot(city, pop, plot.id)[2];
    expect(v.label).toBe(group.label);
    expect(v.plotId).toBe(plot.id);
    expect(v.dwelling).toBe(2);
    expect(v.people.map((p) => p.id)).toEqual(group.people.map((p) => p.id));
    expect(v.people.map((p) => p.name)).toEqual(group.people.map((p) => p.name));
    expect(v.people.map((p) => p.age)).toEqual(group.people.map((p) => p.age));
    for (const p of v.people) expect(personId(city, pop, p.index)).toBe(p.id);
    const plan = planHome(city, pop, pi, 2);
    expect(v.rooms).toEqual(plan.rooms);
    expect(v.doors).toEqual(plan.doors);
    expect(v.furniture).toEqual(plan.furniture);
    expect(v.things).toEqual(plan.things);
    expect(v.outline).toEqual(plan.outline);
    expect(v.kind).toBe('flat');
    // it survives structured cloning to the page
    expect(structuredClone(v)).toEqual(v);
  });

  it('an unknown plot or dwelling gives null', () => {
    const pi = city.plots.findIndex((p) => p.type === 'tenement' && p.dwellings > 0);
    const plot = city.plots[pi];
    expect(homeView(city, pop, 'no-such-plot', 0)).toBeNull();
    expect(homeView(city, pop, plot.id, plot.dwellings)).toBeNull();
    expect(homeView(city, pop, plot.id, -1)).toBeNull();
    expect(homeView(city, pop, plot.id, 0.5)).toBeNull();
    const empty = city.plots.findIndex((p) => p.dwellings === 0);
    expect(empty).toBeGreaterThanOrEqual(0);
    expect(homeView(city, pop, city.plots[empty].id, 0)).toBeNull();
  });

  it('every mention has a label; people carry id and plotId, businesses plotId', () => {
    let persons = 0, businesses = 0;
    for (let pi = 0; pi < city.plots.length && (persons < 5 || businesses < 5); pi += 7) {
      const plot = city.plots[pi];
      for (let d = 0; d < plot.dwellings; d++) {
        const v = homeView(city, pop, plot.id, d)!;
        for (const t of v.things) {
          if (!t.mentions) continue;
          const m = v.mentionLabels[`${t.mentions.kind}:${t.mentions.index}`];
          expect(m, JSON.stringify(t)).toBeDefined();
          expect(m.label.length).toBeGreaterThan(0);
          if (t.mentions.kind === 'person') {
            persons++;
            expect(m.id).toBe(personId(city, pop, t.mentions.index));
            expect(m.plotId).toBe(city.plots[pop.plot[t.mentions.index]].id);
            expect(t.what).toContain(m.label);
          } else {
            businesses++;
            const b = city.businesses[t.mentions.index];
            expect(m.label).toBe(b.name);
            expect(m.plotId).toBe(b.plotId);
          }
        }
        // no stray labels
        const keys = new Set(v.things.filter((t) => t.mentions).map((t) => `${t.mentions!.kind}:${t.mentions!.index}`));
        expect(Object.keys(v.mentionLabels).sort()).toEqual([...keys].sort());
      }
    }
    expect(persons).toBeGreaterThan(0);
    expect(businesses).toBeGreaterThan(0);
  });
});

describe('parseHomeArg', () => {
  it('splits on the last bar, because plot ids contain bars', () => {
    expect(parseHomeArg('s12|L|3|2')).toEqual({ plotId: 's12|L|3', dwelling: 2 });
    expect(parseHomeArg('a|0')).toEqual({ plotId: 'a', dwelling: 0 });
    for (const bad of ['', 'abc', 'a|', 'a|x', 'a|-1', 'a|1.5', '|2', 'a| 2']) expect(parseHomeArg(bad), bad).toBeNull();
  });
});
