import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { buildPopulation } from '../../src/people/population';
import { relativesOf } from '../../src/people/family';
import { personName } from '../../src/people/register';
import { staffList } from '../../src/people/query';
import { OCC_NOT_WORKING, OCC_PUPIL, OCC_RETIRED, OCC_WORKER } from '../../src/people/types';
import { buildRing, tieKind } from '../../src/game/ring';
import { usuallyIn, whereIs } from '../../src/game/routine';
import { cluesAt, hasCause, talk } from '../../src/game/evidence';
import type { Clue, Testimony } from '../../src/game/evidence';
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
          expect(whereIs(pop, i, at(d, 9))).toBe('work');
          expect(whereIs(pop, i, at(d, 16, 59))).toBe('work');
          expect(whereIs(pop, i, at(d, 8))).toBe('home');
          expect(whereIs(pop, i, at(d, 17, 30))).toBe('out');
        }
        const evenings = Array.from({ length: 7 }, (_, d) => whereIs(pop, i, at(d + 7, 20)));
        expect(evenings.filter((w) => w === 'home').length).toBe(6);
        expect(evenings.filter((w) => w === 'out').length).toBe(1);
        expect(whereIs(pop, i, at(3, 23, 30))).toBe('home');
      }
    });

    it('keeps pupils at school by day', () => {
      for (const i of some((i) => pop.occupation[i] === OCC_PUPIL)) {
        expect(whereIs(pop, i, at(0, 9))).toBe('school');
        expect(whereIs(pop, i, at(4, 15, 29))).toBe('school');
        expect(whereIs(pop, i, at(4, 15, 30))).toBe('home');
        expect(whereIs(pop, i, at(5, 10))).toBe('home');
      }
    });

    it('gives the retired and not working one two-hour outing a day', () => {
      for (const i of some((i) => pop.occupation[i] === OCC_RETIRED || pop.occupation[i] === OCC_NOT_WORKING)) {
        for (let d = 0; d < 7; d++) {
          let out = 0;
          for (let m = 0; m < DAY; m += 30) {
            const w = whereIs(pop, i, d * DAY + m);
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
        for (const d of [5, 6]) for (let h = 7; h < 23; h++) { all++; if (whereIs(pop, i, at(d, h)) === 'home') home++; }
        expect(home * 2).toBeGreaterThan(all);
      }
    });

    it('says when someone is usually in', () => {
      const w = some((i) => pop.occupation[i] === OCC_WORKER && pop.work[i] >= 0, 1)[0];
      expect(usuallyIn(pop, w, 'home')).toBe('weekday evenings and weekends');
      expect(usuallyIn(pop, w, 'work')).toBe('weekdays, nine to five');
      const r = some((i) => pop.occupation[i] === OCC_RETIRED, 1)[0];
      expect(usuallyIn(pop, r, 'home')).toBe('most of the day');
      expect(usuallyIn(pop, r, 'work')).toBe('never');
    });

    it('lets every ring member be found at home or at work', () => {
      for (const ring of rings) for (const i of ring.members) {
        let hours = 0;
        for (let d = 0; d < 7; d++) for (let h = 7; h < 23; h++) {
          const w = whereIs(pop, i, at(d, h));
          if (w === 'home' || (w === 'work' && pop.work[i] >= 0)) hours++;
        }
        expect(hours).toBeGreaterThanOrEqual(3);
      }
    });

    it('has ring members clam up unless shown their name, then give the tie upwards', () => {
      for (const ring of rings) for (const i of ring.members) {
        const quiet = talk(city, pop, ring, i, ring.members.filter((j) => j !== i));
        expect(quiet.from).toBe(i);
        expect(quiet.names).toBeUndefined();
        expect(quiet.tie).toBeUndefined();
        const open = talk(city, pop, ring, i, [i]);
        if (i === ring.boss) { expect(open.names).toBeUndefined(); continue; }
        const t = ring.ties[open.tie!];
        expect(t.lower).toBe(i);
        expect(open.names).toBe(t.upper);
        expect(open.text).toContain(personName(pop, t.upper));
        expect(hasRealWord(open.text), open.text).toBe(false);
        expect(hasRealWord(quiet.text), quiet.text).toBe(false);
      }
    });

    /** Ordinary people with some public link to a member. */
    const linked = (ring: Ring): number[] => {
      const out = new Set<number>();
      for (const m of ring.members) {
        for (const r of relativesOf(pop, m)) out.add(r.i);
        for (let i = 0; i < pop.count; i++) if (pop.plot[i] === pop.plot[m] || (pop.work[m] >= 0 && pop.work[i] === pop.work[m])) out.add(i);
      }
      return [...out].filter((i) => !ring.level.has(i));
    };

    it('has ordinary residents name a linked ring member about 70% of the time', () => {
      let all = 0, named = 0;
      for (const ring of rings.slice(0, 6)) for (const i of linked(ring)) {
        const s = talk(city, pop, ring, i, []);
        expect(talk(city, pop, ring, i, [i])).toEqual(s);
        all++;
        expect(s.tie).toBeUndefined();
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
        else if (pop.plot[i] === pop.plot[m] && pop.dwelling[i] === pop.dwelling[m]) expect(s.text).toMatch(/share/i);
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
          const s = talk(city, pop, ring, i, ring.members);
          expect(s.names).toBeUndefined();
          expect(s.tie).toBeUndefined();
          expect(s.text.length).toBeGreaterThan(0);
          expect(hasRealWord(s.text), s.text).toBe(false);
        }
        expect(n).toBeGreaterThan(0);
      }
    });

    const cluesOf = (ring: Ring, i: number): Clue[] => cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]);
    const sameHome = (a: number, b: number) => pop.plot[a] === pop.plot[b] && pop.dwelling[a] === pop.dwelling[b];

    it('gives every tie a clue in the lower home naming the upper, and a secret tie two', () => {
      let lowerClues = 0, businessClues = 0;
      for (const ring of rings) {
        const homes = new Map(ring.members.map((i) => [`${pop.plot[i]}|${pop.dwelling[i]}`, i]));
        const all = [...homes.values()].flatMap((i) => cluesOf(ring, i).map((c) => ({ c, home: i })));
        ring.ties.forEach((t, k) => {
          const up = all.filter(({ c, home }) => c.tie === k && sameHome(home, t.lower)
            && ((c.names.kind === 'person' && c.names.index === t.upper) || (c.names.kind === 'business' && c.names.index === pop.work[t.upper])));
          expect(up.length).toBe(t.kind === 'secret' ? 2 : 1);
          expect(up.some(({ c }) => c.names.kind === 'person')).toBe(true);
          expect(new Set(up.map(({ c }) => c.what)).size).toBe(up.length);
        });
        for (const { c, home } of all) {
          const t = ring.ties[c.tie];
          const down = c.names.kind === 'person' && c.names.index === t.lower;
          if (down) { expect(sameHome(home, t.upper)).toBe(true); lowerClues++; }
          else expect(sameHome(home, t.lower)).toBe(true);
          if (c.names.kind === 'business') { businessClues++; expect(c.names.index).toBe(pop.work[t.upper]); }
          else expect([t.upper, t.lower]).toContain(c.names.index);
          const name = c.names.kind === 'person' ? personName(pop, c.names.index) : city.businesses[c.names.index].name;
          expect(c.what).toContain(name);
          expect(hasRealWord(c.what), c.what).toBe(false);
        }
      }
      expect(lowerClues).toBeGreaterThan(0);
      expect(lowerClues).toBeLessThan(rings.reduce((n, r) => n + r.ties.length, 0) / 2);
      expect(businessClues).toBeGreaterThan(0);
    });

    it('is the same every time, and empty for a home with no ring member', () => {
      const ring = rings[0];
      expect(cluesOf(buildRing(city, pop, 0), ring.start)).toEqual(cluesOf(ring, ring.start));
      const other = some((i) => ring.members.every((m) => !sameHome(i, m)), 1)[0];
      expect(cluesOf(ring, other)).toEqual([]);
    });

    it('has cause only for a home where a known person lives', () => {
      const ring = rings[0];
      const { plot, dwelling } = pop;
      expect(hasCause(pop, plot[ring.start], dwelling[ring.start], [ring.start])).toBe(true);
      expect(hasCause(pop, plot[ring.boss], dwelling[ring.boss], [ring.start])).toBe(false);
      expect(hasCause(pop, plot[ring.start], dwelling[ring.start], [])).toBe(false);
      expect(hasCause(pop, plot[ring.start], dwelling[ring.start] + 1, [ring.start])).toBe(false);
    });

    /**
     * A perfect player using only what the actions show: talks to every known member (again once a clue names them),
     * searches every home with cause and reads the staff list of every workplace a clue names. A staff list points at
     * nobody, so it teaches nothing here. Returns the actions taken when the chain to the person in charge is learned.
     */
    function play(ring: Ring): number {
      const known = new Set([ring.start]), shown = new Set<number>(), learned = new Set<number>();
      const talked = new Set<string>(), searched = new Set<string>(), lists = new Set<number>(), firms = new Set<number>();
      let actions = 0;
      const chain = (): boolean => {
        let i = ring.start;
        for (const l = new Set([i]); i !== ring.boss;) {
          const k = [...learned].find((k) => ring.ties[k].lower === i);
          if (k === undefined || l.has(ring.ties[k].upper)) return false;
          i = ring.ties[k].upper; l.add(i);
        }
        return true;
      };
      const hear = (s: Testimony) => {
        if (s.names !== undefined) known.add(s.names);
        if (s.tie !== undefined) learned.add(s.tie);
      };
      for (let again = true; again;) {
        again = false;
        for (const i of [...known]) {
          const key = `${i}|${shown.has(i)}`;
          if (!talked.has(key)) {
            talked.add(key); actions++; again = true;
            hear(talk(city, pop, ring, i, [...shown]));
            if (chain()) return actions;
          }
          const home = `${pop.plot[i]}|${pop.dwelling[i]}`;
          if (!searched.has(home) && hasCause(pop, pop.plot[i], pop.dwelling[i], [...known])) {
            searched.add(home); actions++; again = true;
            for (const c of cluesOf(ring, i)) {
              if (c.names.kind === 'business') { firms.add(c.names.index); continue; }
              known.add(c.names.index); shown.add(c.names.index); learned.add(c.tie);
            }
            if (chain()) return actions;
          }
        }
        for (const b of firms) {
          if (lists.has(b)) continue;
          lists.add(b); actions++; again = true;
          staffList(city, pop, city.businesses[b].id, 1e9);
        }
      }
      return Infinity;
    }

    it('lets a perfect player reach the person in charge within 60 actions', () => {
      const n = rings.map(play).sort((a, b) => a - b);
      console.log(`fairness ${seed}/${size}: median ${n[12]}, max ${n[24]} actions`);
      expect(n[24]).toBeLessThanOrEqual(60);
    });
  });
}
