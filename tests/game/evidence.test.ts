import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { buildPopulation } from '../../src/people/population';
import { relativesOf } from '../../src/people/family';
import { personName } from '../../src/people/register';
import { GIVEN_NAMES } from '../../src/people/peoplenames';
import { dwellingLabel, residentsOfPlot, staffList } from '../../src/people/query';
import { OCC_INFANT, OCC_NOT_WORKING, OCC_PUPIL, OCC_RETIRED, OCC_WORKER } from '../../src/people/types';
import { buildRing, tieKind } from '../../src/game/ring';
import { usuallyIn, whereIs } from '../../src/game/routine';
import { cluesAt, hasCause, identify, talk } from '../../src/game/evidence';
import type { Clue } from '../../src/game/evidence';
import type { Ring } from '../../src/game/types';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';

const SEEDS = Array.from({ length: 25 }, (_, k) => k);
const DAY = 1440;
/** Minutes since day 1 00:00 (a Monday). */
const at = (day: number, h: number, m = 0) => day * DAY + h * 60 + m;
/** isReal splits on spaces only, so punctuation is taken off first. */
const hasRealWord = (s: string) => isReal(s.replace(/[^A-Za-z0-9\s-]/g, ' '));

for (const [seed, size] of [[2, 3000], [4, 4000]] as const) {
  describe(`evidence, city ${seed} at ${size}`, () => {
    let city: City;
    let pop: Population;
    let rings: Ring[];
    beforeAll(() => {
      city = generateCity(seed, { size });
      pop = buildPopulation(city);
      rings = SEEDS.map((s) => buildRing(city, pop, s));
    }, 240_000);

    const some = (pred: (i: number) => boolean, n = 40): number[] => {
      const out: number[] = [];
      for (let i = 0; i < pop.count && out.length < n; i += 7) if (pred(i)) out.push(i);
      expect(out.length).toBeGreaterThan(0);
      return out;
    };

    it('keeps workers at work on weekdays and home most evenings', () => {
      for (const i of some((i) => pop.occupation[i] === OCC_WORKER && pop.work[i] >= 0)) {
        for (let d = 0; d < 5; d++) {
          expect(whereIs(city, pop, i, at(d, 9))).toBe('work');
          expect(whereIs(city, pop, i, at(d, 16, 59))).toBe('work');
          expect(whereIs(city, pop, i, at(d, 8))).toBe('home');
          expect(whereIs(city, pop, i, at(d, 17, 30))).toBe('out');
        }
        const evenings = Array.from({ length: 7 }, (_, d) => whereIs(city, pop, i, at(d + 7, 20)));
        expect(evenings.filter((w) => w === 'home').length).toBe(6);
        expect(evenings.filter((w) => w === 'out').length).toBe(1);
        expect(whereIs(city, pop, i, at(3, 23, 30))).toBe('home');
      }
    });

    it('keeps pupils at school by day', () => {
      for (const i of some((i) => pop.occupation[i] === OCC_PUPIL)) {
        expect(whereIs(city, pop, i, at(0, 9))).toBe('school');
        expect(whereIs(city, pop, i, at(4, 15, 29))).toBe('school');
        expect(whereIs(city, pop, i, at(4, 15, 30))).toBe('home');
        expect(whereIs(city, pop, i, at(5, 10))).toBe('home');
      }
    });

    it('gives the retired and not working one two-hour outing a day', () => {
      for (const i of some((i) => pop.occupation[i] === OCC_RETIRED || pop.occupation[i] === OCC_NOT_WORKING)) {
        for (let d = 0; d < 7; d++) {
          let out = 0;
          for (let m = 0; m < DAY; m += 30) {
            const w = whereIs(city, pop, i, d * DAY + m);
            expect(['home', 'out']).toContain(w);
            if (w === 'out') out += 30;
          }
          expect(out).toBe(120);
        }
      }
    });

    it('keeps people mostly at home at weekends', () => {
      for (const i of some((i) => pop.age[i] >= 18)) {
        let home = 0, all = 0;
        for (const d of [5, 6]) for (let h = 7; h < 23; h++) { all++; if (whereIs(city, pop, i, at(d, h)) === 'home') home++; }
        expect(home * 2).toBeGreaterThan(all);
      }
    });

    it('gives habits that depend on the city as well as the person', () => {
      const other = { ...city, seed: city.seed + 1 };
      const ids = some((i) => pop.occupation[i] === OCC_RETIRED);
      const day = (c: City) => ids.map((i) => Array.from({ length: 48 }, (_, k) => whereIs(c, pop, i, k * 30)).join());
      expect(day(other)).not.toEqual(day(city));
    });

    it('says when someone is usually in', () => {
      const w = some((i) => pop.occupation[i] === OCC_WORKER && pop.work[i] >= 0, 1)[0];
      expect(usuallyIn(pop, w, 'home')).toBe('weekday evenings and weekends');
      expect(usuallyIn(pop, w, 'work')).toBe('weekdays, nine to five');
      const r = some((i) => pop.occupation[i] === OCC_RETIRED, 1)[0];
      expect(usuallyIn(pop, r, 'home')).toBe('most of the day');
      expect(usuallyIn(pop, r, 'work')).toBe('never');
      const p = some((i) => pop.occupation[i] === OCC_PUPIL, 1)[0];
      expect(usuallyIn(pop, p, 'home')).toBe('weekdays from 15:30, and weekends');
    });

    it('lets every ring member be found at home or at work', () => {
      for (const ring of rings) for (const i of ring.members) {
        let hours = 0;
        for (let d = 0; d < 7; d++) for (let h = 7; h < 23; h++) {
          const w = whereIs(city, pop, i, at(d, h));
          if (w === 'home' || (w === 'work' && pop.work[i] >= 0)) hours++;
        }
        expect(hours).toBeGreaterThanOrEqual(3);
      }
    });

    /** Ordinary people with some public link to a member. */
    const linked = (ring: Ring): number[] => {
      const out = new Set<number>();
      for (const m of ring.members) {
        for (const r of relativesOf(pop, m)) out.add(r.i);
        for (let i = 0; i < pop.count; i++) if (pop.plot[i] === pop.plot[m] || (pop.work[m] >= 0 && pop.work[i] === pop.work[m])) out.add(i);
      }
      return [...out].filter((i) => !ring.level.has(i) && pop.age[i] >= 12);
    };

    const linked0 = (ring: Ring): number[] => {
      const out: number[] = [];
      for (let j = 0; j < pop.count; j++) if (!ring.level.has(j) && ring.members.some((m) => pop.plot[j] === pop.plot[m])) out.push(j);
      return out;
    };

    it('has ordinary residents name a linked ring member about 70% of the time', () => {
      let all = 0, named = 0;
      for (const ring of rings.slice(0, 6)) for (const i of linked(ring)) {
        const s = talk(city, pop, ring, i, []);
        expect(talk(city, pop, ring, i, allIds(ring))).toEqual(s);
        all++;
        expect(s.confirms).toBeUndefined();
        expect(hasRealWord(s.text), s.text).toBe(false);
        expect(s.text).not.toMatch(/next door/i);
        if (s.names === undefined) continue;
        named++;
        const m = s.names;
        expect(ring.level.has(m)).toBe(true);
        expect(tieKind(city, pop, i, m)).not.toBe('secret');
        expect(s.text).toContain(personName(pop, m));
        const rel = relativesOf(pop, i).find((r) => r.i === m);
        const sameWork = pop.work[i] >= 0 && pop.work[i] === pop.work[m];
        if (rel) expect(s.text).toMatch(/my (mum|dad|son|daughter|brother|sister)\b/i);
        else if (sameWork) expect(s.text).toMatch(/work/i);
        else if (pop.plot[i] === pop.plot[m] && pop.dwelling[i] === pop.dwelling[m]) expect(s.text).toMatch(/lives with me/i);
        else expect(s.text).toMatch(/lives (near|in my building)/i);
      }
      expect(all).toBeGreaterThan(200);
      expect(named / all).toBeGreaterThan(0.62);
      expect(named / all).toBeLessThan(0.78);
    });

    it('has people with no link say nothing useful', () => {
      for (const ring of rings.slice(0, 6)) {
        let n = 0;
        for (let i = 0; i < pop.count && n < 30; i += 101) {
          if (ring.level.has(i) || ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret')) continue;
          n++;
          const s = talk(city, pop, ring, i, allIds(ring));
          expect(s.names).toBeUndefined();
          expect(s.confirms).toBeUndefined();
          expect(s.text.length).toBeGreaterThan(0);
          expect(hasRealWord(s.text), s.text).toBe(false);
        }
        expect(n).toBeGreaterThan(0);
      }
    });

    const cluesOf = (ring: Ring, i: number): Clue[] => cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]);
    const sameHome = (a: number, b: number) => pop.plot[a] === pop.plot[b] && pop.dwelling[a] === pop.dwelling[b];
    /** Every clue of a case, with the member whose home holds it (one entry per home). */
    const allClues = (ring: Ring): { c: Clue; home: number }[] => {
      const homes = new Map(ring.members.map((i) => [`${pop.plot[i]}|${pop.dwelling[i]}`, i]));
      return [...homes.values()].flatMap((home) => cluesOf(ring, home).map((c) => ({ c, home })));
    };
    const allIds = (ring: Ring): string[] => allClues(ring).map(({ c }) => c.id);
    const indexOfId = (id: string): number => {
      const [plot, d, m] = [id.slice(0, id.lastIndexOf('.', id.lastIndexOf('.') - 1)), ...id.split('.').slice(-2)];
      const p = city.plots.findIndex((q) => q.id === plot);
      return pop.homeStart[pop.homeKey[p] + Number(d)] + Number(m);
    };
    const staffIndices = (b: number): number[] => staffList(city, pop, city.businesses[b].id, 1e9).people.map((p) => indexOfId(p.id));
    const firstOf = (i: number): string => GIVEN_NAMES[pop.given[i]];
    /** Can a clue point at this person by first name and firm? */
    const byFirm = (i: number): boolean => {
      const w = pop.work[i];
      return w >= 0 && !isReal(city.businesses[w].name) && staffIndices(w).filter((j) => pop.given[j] === pop.given[i]).length === 1;
    };

    it('gives every tie an indirect clue below and a full name above', () => {
      const forms = { firm: 0, address: 0 };
      for (const ring of rings) {
        const all = allClues(ring);
        expect(new Set(all.map(({ c }) => c.id)).size).toBe(all.length);
        expect(all.length).toBe(2 * ring.ties.length);
        ring.ties.forEach((t, k) => {
          const mine = all.filter(({ c }) => c.tie === k);
          expect(mine.length).toBe(2);
          const down = mine.find(({ c }) => c.names.kind === 'person')!, up = mine.find(({ c }) => c.names.kind !== 'person')!;
          expect(sameHome(down.home, t.upper)).toBe(true);
          expect(down.c.names).toEqual({ kind: 'person', index: t.lower });
          expect(down.c.what).toContain(personName(pop, t.lower));
          expect(sameHome(up.home, t.lower)).toBe(true);
          const n = up.c.names;
          expect(up.c.what).toContain(firstOf(t.upper));
          expect(up.c.what).not.toContain(personName(pop, t.upper));
          if (n.kind === 'firm') {
            expect(byFirm(t.upper)).toBe(true);
            expect(n).toEqual({ kind: 'firm', first: firstOf(t.upper), business: pop.work[t.upper] });
            expect(up.c.what).toContain(city.businesses[n.business].name);
            forms.firm++;
          } else {
            expect(byFirm(t.upper)).toBe(false);
            expect(n).toEqual({ kind: 'address', first: firstOf(t.upper), plotIndex: pop.plot[t.upper], dwelling: pop.dwelling[t.upper] });
            expect(up.c.what).toContain(dwellingLabel(city.plots[pop.plot[t.upper]], pop.dwelling[t.upper]));
            forms.address++;
          }
          for (const { c } of mine) expect(hasRealWord(c.what), c.what).toBe(false);
        });
      }
      expect(forms.firm).toBeGreaterThan(0);
      expect(forms.address).toBeGreaterThan(0);
    });

    it('is the same every time, and empty for a home with no ring member', () => {
      const ring = rings[0];
      expect(cluesOf(buildRing(city, pop, 0), ring.start)).toEqual(cluesOf(ring, ring.start));
      const other = some((i) => ring.members.every((m) => !sameHome(i, m)), 1)[0];
      expect(cluesOf(ring, other)).toEqual([]);
    });

    it('identifies an indirect clue only once its person has been seen', () => {
      for (const ring of rings) for (const { c } of allClues(ring)) {
        const t = ring.ties[c.tie];
        if (c.names.kind === 'person') { expect(identify(pop, ring, c.id, [])).toBe(t.lower); continue; }
        expect(identify(pop, ring, c.id, [])).toBeNull();
        expect(identify(pop, ring, c.id, [t.lower])).toBeNull();
        expect(identify(pop, ring, c.id, [t.lower, t.upper])).toBe(t.upper);
      }
      expect(identify(pop, rings[0], 'nonsense', rings[0].members)).toBeNull();
    });

    it('has a ring member confirm only the ties whose clues are held', () => {
      for (const ring of rings) {
        const all = allClues(ring);
        for (const i of ring.members) {
          const mine = all.filter(({ c }) => ring.ties[c.tie].lower === i || ring.ties[c.tie].upper === i);
          const quiet = talk(city, pop, ring, i, all.filter((x) => !mine.includes(x)).map(({ c }) => c.id));
          expect(quiet.from).toBe(i);
          expect(quiet.names).toBeUndefined();
          expect(quiet.confirms).toBeUndefined();
          expect(quiet.how).toBeUndefined();
          expect(hasRealWord(quiet.text), quiet.text).toBe(false);
          for (const { c } of mine) {
            const open = talk(city, pop, ring, i, [c.id]);
            expect(open.confirms).toEqual([{ clue: c.id, tie: c.tie }]);
            expect(open.how).toBe('testimony');
            expect(open.names).toBeUndefined();
            expect(open.text).not.toBe(quiet.text);
            expect(hasRealWord(open.text), open.text).toBe(false);
          }
          const every = talk(city, pop, ring, i, mine.map(({ c }) => c.id));
          expect(every.confirms!.map((x) => x.clue).sort()).toEqual(mine.map(({ c }) => c.id).sort());
        }
      }
    });

    it('gets no speech, names or ties from small children', () => {
      let n = 0;
      for (const ring of rings.slice(0, 6)) {
        const small = linked0(ring).filter((i) => pop.age[i] < 12 || pop.occupation[i] === OCC_INFANT);
        for (const i of small) {
          n++;
          const s = talk(city, pop, ring, i, allIds(ring));
          expect(s.names).toBeUndefined();
          expect(s.confirms).toBeUndefined();
          expect(s.text).toMatch(/^\(.*\)$/);
          for (const m of ring.members) expect(s.text).not.toContain(personName(pop, m));
        }
      }
      expect(n).toBeGreaterThan(0);
    });

    it('has cause for the case-file person and identified people only', () => {
      const ring = rings[0];
      const { plot, dwelling } = pop;
      expect(hasCause(pop, ring, plot[ring.start], dwelling[ring.start], [])).toBe(true);
      expect(hasCause(pop, ring, plot[ring.boss], dwelling[ring.boss], [])).toBe(false);
      expect(hasCause(pop, ring, plot[ring.boss], dwelling[ring.boss], [ring.boss])).toBe(true);
      expect(hasCause(pop, ring, plot[ring.start], dwelling[ring.start] + 1, [])).toBe(false);
    });

    /** At home at some visitable hour of the week. */
    const everHome = (i: number, where: 'home' | 'work' = 'home'): boolean => {
      for (let d = 0; d < 7; d++) for (let h = 7; h < 23; h++) if (whereIs(city, pop, i, at(d, h)) === where) return true;
      return false;
    };

    /**
     * What the player sees at an address or on a staff list, then `identify`. The clue's first name must pick out one
     * person among those seen, and that person is the one identified.
     */
    function resolve(ring: Ring, c: Clue): number {
      const n = c.names;
      if (n.kind === 'person') return identify(pop, ring, c.id, [])!;
      const seen = n.kind === 'firm' ? staffIndices(n.business)
        : residentsOfPlot(city, pop, city.plots[n.plotIndex].id).find((d) => d.dwelling === n.dwelling)!
          .people.map((p) => indexOfId(p.id)).filter((i) => everHome(i));
      const matches = seen.filter((i) => firstOf(i) === n.first);
      expect(matches.length, c.what).toBe(1);
      expect(identify(pop, ring, c.id, seen)).toBe(matches[0]);
      return matches[0];
    }
    const placeOf = (c: Clue): number =>
      c.names.kind === 'firm' ? city.plots.findIndex((p) => p.id === city.businesses[(c.names as { business: number }).business].plotId)
        : (c.names as { plotIndex: number }).plotIndex;

    /**
     * A player who follows only what is shown: search a home, confront its member with the indirect clue, find the
     * person it means on a staff list or at an address, go there and search. Each journey, talk, search and staff list
     * is one action; the detective starts at the case-file address. Returns the actions taken until the chain of
     * proven ties leads from the start to the person in charge.
     */
    function play(ring: Ring): number {
      let actions = 0, place = pop.plot[ring.start];
      const go = (p: number) => { if (p !== place) { place = p; actions++; } };
      const identified: number[] = [ring.start], confirmed = new Set<number>(), searched = new Set<string>();
      const proven = (): boolean => {
        let i = ring.start;
        while (i !== ring.boss) {
          const k = [...confirmed].find((k) => ring.ties[k].lower === i && identified.includes(ring.ties[k].upper));
          if (k === undefined) return false;
          i = ring.ties[k].upper;
        }
        return true;
      };
      for (let q = 0; q < identified.length; q++) {
        const i = identified[q], home = `${pop.plot[i]}|${pop.dwelling[i]}`;
        if (searched.has(home)) continue;
        searched.add(home);
        expect(hasCause(pop, ring, pop.plot[i], pop.dwelling[i], identified)).toBe(true);
        go(pop.plot[i]); actions++;
        for (const c of cluesOf(ring, i)) {
          if (c.names.kind === 'person') continue;
          // confront whoever lives here: the one the tie starts from is the only one who will answer
          const household = residentsOfPlot(city, pop, city.plots[pop.plot[i]].id).find((d) => d.dwelling === pop.dwelling[i])!;
          const member = household.people.map((p) => indexOfId(p.id)).find((j) => talk(city, pop, ring, j, [c.id]).confirms)!;
          expect(everHome(member)).toBe(true);
          go(pop.plot[member]); actions++;
          for (const x of talk(city, pop, ring, member, [c.id]).confirms!) confirmed.add(x.tie);
          go(placeOf(c));
          if (c.names.kind === 'firm') actions++;
          const found = resolve(ring, c);
          if (!identified.includes(found)) identified.push(found);
          if (proven()) return actions;
        }
      }
      return Infinity;
    }

    it('takes a follower of the clues between 12 and 80 actions', () => {
      const n = rings.map(play);
      const sorted = [...n].sort((a, b) => a - b);
      console.log(`fairness ${seed}/${size}: min ${sorted[0]}, median ${sorted[12]}, max ${sorted[24]} actions`);
      expect(sorted[0], n.join()).toBeGreaterThanOrEqual(12);
      expect(sorted[24]).toBeLessThanOrEqual(80);
    });

    it('lets an exhaustive player find every ring member', () => {
      for (const ring of rings) {
        const identified = new Set([ring.start]), searched = new Set<string>();
        for (const i of identified) {
          const home = `${pop.plot[i]}|${pop.dwelling[i]}`;
          if (searched.has(home)) continue;
          searched.add(home);
          expect(hasCause(pop, ring, pop.plot[i], pop.dwelling[i], [...identified])).toBe(true);
          for (const c of cluesOf(ring, i)) identified.add(resolve(ring, c));
        }
        expect([...identified].sort((a, b) => a - b)).toEqual(ring.members);
      }
    });
  });
}
