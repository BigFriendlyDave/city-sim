import { keeperOf } from '../../src/game/cars';
import { carIn, spotsOf } from '../../src/game/traffic';
import { carsOn } from '../../src/street/cars';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { buildPopulation } from '../../src/people/population';
import { relativesOf } from '../../src/people/family';
import { personId, personName } from '../../src/people/register';
import { GIVEN_NAMES } from '../../src/people/peoplenames';
import { dwellingLabel, residentsOfPlot, staffList } from '../../src/people/query';
import { OCC_INFANT, OCC_NOT_WORKING, OCC_PUPIL, OCC_RETIRED, OCC_WORKER } from '../../src/people/types';
import { buildRing, firmOf, tieKind } from '../../src/game/ring';
import { usuallyIn, whereIs } from '../../src/game/routine';
import { cluesAt, hasCause, identify, lieTarget, talk } from '../../src/game/evidence';
import type { Clue } from '../../src/game/evidence';
import type { Act } from '../../src/game/protocol';
import {
  BRUSHOFF_LINES, BUILDING_LINES, CALLER_LINES, CAR_LINES, CONFIRM_LINES, DENIAL_LINES, HOUSEMATE_LINES, LIE_LINES, NEAR_LINES, NEUTRAL_LINES,
  RELATIVE_LINES, WORKMATE_LINES,
} from '../../src/game/cluedata';
import type { Ring } from '../../src/game/types';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';

const SEEDS = Array.from({ length: 25 }, (_, k) => k);
const DAY = 1440;
/** Minutes since day 1 00:00 (a Monday). */
const at = (day: number, h: number, m = 0) => day * DAY + h * 60 + m;
/** isReal splits on spaces only, so punctuation is taken off first. */
const hasRealWord = (s: string) => isReal(s.replace(/[^A-Za-z0-9\s-]/g, ' '));

/** The templates of ordinary talk: what anyone may say with nothing held. */
const PLAIN = [...BRUSHOFF_LINES, ...NEUTRAL_LINES, ...RELATIVE_LINES, ...WORKMATE_LINES, ...HOUSEMATE_LINES, ...BUILDING_LINES, ...NEAR_LINES, ...CAR_LINES, ...CALLER_LINES];
/** Does `text` come from this template? */
const fits = (template: string, text: string): boolean =>
  new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[a-z]\}/g, '.+')}$`).test(text);
const templateOf = (lines: readonly string[], text: string): string | undefined => lines.find((l) => fits(l, text));
const worlds = new Map<number, { city: City; pop: Population; rings: Ring[] }>();
/** A city with its 25 cases, made once. */
function world(seed: number, size: number) {
  let w = worlds.get(seed);
  if (!w) {
    const city = generateCity(seed, { size });
    const pop = buildPopulation(city);
    worlds.set(seed, (w = { city, pop, rings: SEEDS.map((s) => buildRing(city, pop, s)) }));
  }
  return w;
}

for (const [seed, size] of [[2, 3000], [4, 4000]] as const) {
  describe(`evidence, city ${seed} at ${size}`, () => {
    let city: City;
    let pop: Population;
    let rings: Ring[];
    beforeAll(() => {
      ({ city, pop, rings } = world(seed, size));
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
          expect(['home', 'out']).toContain(whereIs(city, pop, i, at(d, 8)));
          expect(whereIs(city, pop, i, at(d, 17, 30))).toBe('out');
        }
        const evenings = Array.from({ length: 7 }, (_, d) => whereIs(city, pop, i, at(d + 7, 20)));
        // the weekly evening out, and now and then another
        expect(evenings.filter((w) => w === 'home').length).toBeGreaterThanOrEqual(3);
        expect(evenings.filter((w) => w === 'out').length).toBeGreaterThanOrEqual(1);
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
          let out = 0, byDay = 0;
          for (let m = 0; m < DAY; m += 30) {
            const w = whereIs(city, pop, i, d * DAY + m);
            expect(['home', 'out']).toContain(w);
            if (w !== 'out') continue;
            out += 30;
            // the early and evening slots also hold the odd unexplained absence
            if (m >= 9 * 60 && m < 18 * 60) byDay += 30;
          }
          expect(out).toBeGreaterThanOrEqual(120);
          expect(byDay).toBeLessThanOrEqual(120);
        }
      }
    });

    it('keeps people mostly at home at weekends', () => {
      for (const i of some((i) => pop.age[i] >= 18)) {
        let home = 0, all = 0;
        for (const d of [5, 6]) for (let h = 9; h < 18; h++) { all++; if (whereIs(city, pop, i, at(d, h)) === 'home') home++; }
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

    it('has ordinary residents name a linked ring member about half the time', () => {
      let all = 0, named = 0;
      for (const ring of rings.slice(0, 6)) for (const i of linked(ring)) {
        const s = talk(city, pop, ring, i, []);
        if (!ring.members.some((m) => lieTarget(city, pop, ring, m) === i)) expect(talk(city, pop, ring, i, allIds(ring))).toEqual(s);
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
      expect(named / all).toBeGreaterThan(0.42);
      expect(named / all).toBeLessThan(0.58);
    }, 30_000);

    it('has people with no link say nothing useful', () => {
      for (const ring of rings.slice(0, 6)) {
        let n = 0;
        for (let i = 0; i < pop.count && n < 30; i += 101) {
          if (ring.level.has(i) || ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret')) continue;
          n++;
          const s = talk(city, pop, ring, i, allIds(ring));
          expect(s.names).toBeUndefined();
          expect(s.confirms).toBeUndefined();
          if (s.car) expect(templateOf(CALLER_LINES, s.text), s.text).toBeDefined();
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
    /** Everyone on the staff list of any business called this: a clue shows the name, not which one. */
    const staffByName = (name: string): number[] => city.businesses.flatMap((b, k) => (b.name === name ? staffIndices(k) : []));
    /** Can a clue point at this person by first name and firm? */
    const byFirm = (i: number): boolean => {
      const w = pop.work[i];
      return w >= 0 && !isReal(city.businesses[w].name) && staffByName(city.businesses[w].name).filter((j) => pop.given[j] === pop.given[i]).length === 1;
    };

    it('names no firm when the first name is on the staff of another business of that name', () => {
      const count = new Map<string, number>();
      for (const b of city.businesses) count.set(b.name, (count.get(b.name) ?? 0) + 1);
      let shared = 0;
      for (const [name, n] of count) {
        if (n < 2) continue;
        const staff = staffByName(name);
        for (const i of staff) {
          const twins = staff.filter((j) => pop.given[j] === pop.given[i]);
          if (twins.length === 1 || twins.filter((j) => pop.work[j] === pop.work[i]).length > 1) continue;
          expect(firmOf(city, pop, i), `${firstOf(i)} at ${name}`).toBe(-1);
          shared++;
        }
      }
      expect(shared).toBeGreaterThan(0);
    });

    it('gives clue ids that depend on the city as well as the case', () => {
      const ring = rings[0];
      expect(ring.citySeed).toBe(city.seed);
      const other = { ...ring, citySeed: city.seed + 1 };
      const ids = (r: Ring) => cluesAt(city, pop, r, pop.plot[r.start], pop.dwelling[r.start]).map((c) => c.id);
      expect(ids(ring).length).toBeGreaterThan(0);
      expect(ids(other)).not.toEqual(ids(ring));
    });

    it('gives every tie an indirect clue below and a full name above', () => {
      const forms = { firm: 0, address: 0, car: 0 }, whens = new Set<string>();
      for (const ring of rings) {
        const all = allClues(ring);
        expect(new Set(all.map(({ c }) => c.id)).size).toBe(all.length);
        expect(all.length).toBe(2 * ring.ties.length + 1); // and the decoy
        ring.ties.forEach((t, k) => {
          const mine = all.filter(({ c }) => c.tie === k);
          expect(mine.length).toBe(2);
          const down = mine.find(({ c }) => c.names.kind === 'person')!, up = mine.find(({ c }) => c.names.kind !== 'person')!;
          expect(sameHome(down.home, t.upper)).toBe(true);
          expect(down.c.names).toEqual({ kind: 'person', index: t.lower });
          expect(down.c.what).toContain(personName(pop, t.lower));
          expect(sameHome(up.home, t.lower)).toBe(true);
          const n = up.c.names;
          expect(up.c.what).not.toContain(personName(pop, t.upper));
          if (n.kind !== 'car') expect(up.c.what).toContain(firstOf(t.upper));
          if (n.kind === 'car') {
            expect(spotsOf(city, pop, ring, t.upper)).toContainEqual(n.spot);
            expect(up.c.what).toContain(n.spot.when);
            whens.add(n.spot.when);
            // never only where the car is on weekdays
            expect(n.other).toEqual(n.spot.when === 'weekdays' ? spotsOf(city, pop, ring, t.upper)[0] : null);
            if (n.other) for (const word of [n.other.street, n.other.near]) expect(up.c.what).toContain(word);
            for (const word of [n.spot.car.words, n.spot.ends, n.spot.street, n.spot.near]) expect(up.c.what).toContain(word);
            expect(up.c.what).not.toContain(n.spot.car.plate);
            forms.car++;
          } else if (n.kind === 'firm') {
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
      expect([...whens].sort()).toEqual(['evenings', 'most days', 'weekdays']);
      // about one in three, but for those with no car to speak of
      const share = forms.car / (forms.car + forms.firm + forms.address);
      expect(share).toBeGreaterThan(0.2);
      expect(share).toBeLessThan(0.42);
    });

    it('is the same every time, and empty for a home with no ring member', () => {
      const ring = rings[0];
      expect(cluesOf(buildRing(city, pop, 0), ring.start)).toEqual(cluesOf(ring, ring.start));
      const other = some((i) => ring.members.every((m) => !sameHome(i, m)), 1)[0];
      expect(cluesOf(ring, other)).toEqual([]);
    });

    it('identifies an indirect clue only once its person has been seen', () => {
      for (const ring of rings) for (const { c } of allClues(ring)) {
        if (c.tie < 0) continue; // the decoy has its own test
        const t = ring.ties[c.tie];
        if (c.names.kind === 'person') { expect(identify(pop, ring, c.id, [])).toBe(t.lower); continue; }
        expect(identify(pop, ring, c.id, [])).toBeNull();
        expect(identify(pop, ring, c.id, [t.lower])).toBeNull();
        expect(identify(pop, ring, c.id, [t.lower, t.upper])).toBe(t.upper);
      }
      expect(identify(pop, rings[0], 'nonsense', rings[0].members)).toBeNull();
    });

    const mineOf = (ring: Ring, i: number): Clue[] =>
      allClues(ring).map(({ c }) => c).filter((c) => c.tie >= 0 && (ring.ties[c.tie].lower === i || ring.ties[c.tie].upper === i));
    const STEPS = [0, 1, 2, 3] as const;

    it('has a ring member confirm only the ties whose clues are held', () => {
      for (const ring of rings) {
        for (const i of ring.members) {
          const mine = mineOf(ring, i);
          const others = allIds(ring).filter((id) => !mine.some((c) => c.id === id));
          const quiet = talk(city, pop, ring, i, others, 3);
          expect(quiet).toEqual(talk(city, pop, ring, i, [], 3));
          expect(quiet.from).toBe(i);
          expect(quiet.confirms).toBeUndefined();
          expect(quiet.how).toBeUndefined();
          expect(hasRealWord(quiet.text), quiet.text).toBe(false);
          for (const c of mine) {
            const open = talk(city, pop, ring, i, [c.id]);
            expect(open.confirms).toEqual([{ clue: c.id, tie: c.tie }]);
            expect(open.how).toBe('testimony');
            expect(open.text).not.toBe(quiet.text);
            expect(hasRealWord(open.text), open.text).toBe(false);
          }
          const every = talk(city, pop, ring, i, mine.map((c) => c.id));
          expect(every.confirms!.map((x) => x.clue).sort()).toEqual(mine.map((c) => c.id).sort());
        }
      }
    });

    it('lies only about a real adult outside the ring with a link to the liar', () => {
      for (const ring of rings) for (const m of ring.members) {
        const j = lieTarget(city, pop, ring, m)!;
        expect(j, `member ${m}`).not.toBeNull();
        expect(lieTarget(city, pop, buildRing(city, pop, ring.caseSeed), m)).toBe(j);
        expect(ring.level.has(j)).toBe(false);
        expect(j).not.toBe(ring.decoy);
        expect(pop.age[j]).toBeGreaterThanOrEqual(18);
        expect(tieKind(city, pop, j, m)).not.toBe('secret');
        expect(pop.plot[j]).not.toBe(pop.plot[m]);
        for (const x of ring.members) {
          expect(sameHome(j, x)).toBe(false);
          expect(personName(pop, j)).not.toBe(personName(pop, x));
        }
        expect(hasRealWord(personName(pop, j))).toBe(false);
      }
    });

    it('lies with a confirmation more often the more alarmed the ring is', () => {
      const lies = [0, 0, 0, 0];
      let all = 0;
      for (const ring of rings) for (const m of ring.members) {
        const held = mineOf(ring, m).map((c) => c.id);
        all++;
        let lied = false;
        for (const step of STEPS) {
          const s = talk(city, pop, ring, m, held, step);
          expect(talk(city, pop, ring, m, held, step)).toEqual(s);
          // whatever is said, only held clues are confirmed
          expect(s.confirms!.map((x) => x.clue).sort()).toEqual([...held].sort());
          if (s.names === undefined) {
            expect(lied, 'a liar goes on lying as the alarm grows').toBe(false);
            expect(CONFIRM_LINES).toContain(s.text);
            continue;
          }
          lied = true;
          lies[step]++;
          expect(s.names).toBe(lieTarget(city, pop, ring, m));
          expect(templateOf(LIE_LINES, s.text), s.text).toBeDefined();
          expect(s.text).toContain(personName(pop, s.names));
          expect(hasRealWord(s.text), s.text).toBe(false);
        }
        expect(talk(city, pop, ring, m, held)).toEqual(talk(city, pop, ring, m, held, 0));
      }
      expect(lies[0] / all).toBeGreaterThan(0.1);
      expect(lies[0] / all).toBeLessThan(0.35);
      expect(lies[3] / all).toBeGreaterThan(0.55);
      expect(lies[3] / all).toBeLessThan(0.85);
      expect(lies[1]).toBeGreaterThan(lies[0]);
      expect(lies[2]).toBeGreaterThan(lies[1]);
      expect(lies[3]).toBeGreaterThan(lies[2]);
    });

    /** A talk with m, as the history has it. */
    const talked = (m: number): Act[] => [{ t: at(1, 10), kind: 'talk', target: personId(city, pop, m) }];
    /** What j says when that talk was at `then` and the mood is now at `now`. */
    const after = (ring: Ring, j: number, held: string[], m: number, then: number, now = then) =>
      talk(city, pop, ring, j, held, now, talked(m), () => then);
    const denies = (text: string): boolean => templateOf(DENIAL_LINES, text) !== undefined;

    it('has the one lied about deny it with something to check, once the lie has been told', () => {
      let denials = 0, jobs = 0, streets = 0, calmer = 0;
      for (const ring of rings) {
        for (const m of ring.members) {
          const mine = mineOf(ring, m).map((c) => c.id);
          const j = lieTarget(city, pop, ring, m)!;
          const held = [mine[0]];
          // not before the member has been talked to, and not for a talk with someone else
          expect(denies(talk(city, pop, ring, j, held, 3, [], () => 3).text)).toBe(false);
          expect(denies(talk(city, pop, ring, j, held, 3, talked(ring.members.find((x) => x !== m && lieTarget(city, pop, ring, x) !== j)!), () => 3).text)).toBe(false);
          for (const step of STEPS) {
            const lied = talk(city, pop, ring, m, mine, step).names !== undefined;
            const s = after(ring, j, held, m, step);
            // a talk at a step where they would not lie leaves nothing to deny
            if (!lied) { expect(denies(s.text), `member ${m} step ${step}`).toBe(false); calmer++; continue; }
            expect(s.names).toBeUndefined();
            expect(s.confirms).toBeUndefined();
            const template = templateOf(DENIAL_LINES, s.text);
            expect(template, s.text).toBeDefined();
            if (step < 3) continue;
            denials++;
            // it stands however the alarm cools after
            expect(after(ring, j, held, m, step, 0)).toEqual(s);
            // and needs the clue
            expect(denies(after(ring, j, [], m, step).text)).toBe(false);
            if (template!.includes('{b}')) { expect(s.text).toContain(city.businesses[pop.work[j]].name); jobs++; }
            else { expect(s.text).toContain(city.plots[pop.plot[j]].address.street); streets++; }
            for (const x of ring.members) expect(s.text).not.toContain(personName(pop, x));
            expect(hasRealWord(s.text), s.text).toBe(false);
          }
        }
        // and nobody else ever denies anything
        const targets = new Set(ring.members.map((m) => lieTarget(city, pop, ring, m)));
        const held = allIds(ring);
        const all: Act[] = ring.members.flatMap(talked);
        for (let i = 0; i < pop.count; i += 11) {
          if (!targets.has(i)) expect(denies(talk(city, pop, ring, i, held, 3, all, () => 3).text)).toBe(false);
        }
      }
      expect(denials).toBeGreaterThan(50);
      expect(calmer).toBeGreaterThan(0);
      expect(jobs).toBeGreaterThan(0);
      expect(streets).toBeGreaterThan(0);
    }, 120_000);

    it('works out the step of a past talk from the history by itself', () => {
      let told = 0, untold = 0;
      for (const ring of rings) for (const m of ring.members) {
        const mine = mineOf(ring, m).map((c) => c.id);
        // day 1: nothing yet to alarm the ring
        const lied = talk(city, pop, ring, m, mine, 0).names !== undefined;
        const s = talk(city, pop, ring, lieTarget(city, pop, ring, m)!, [mine[0]], 3, talked(m));
        // another member may have the same target, but they have not been talked to
        expect(denies(s.text)).toBe(lied);
        if (lied) told++; else untold++;
      }
      expect(told).toBeGreaterThan(0);
      expect(untold).toBeGreaterThan(0);
    });

    it('has a member with nothing held brush off, gossip or say little', () => {
      let all = 0, brush = 0, gossips = 0, neutral = 0;
      for (const ring of rings) for (const i of ring.members) {
        const s = talk(city, pop, ring, i, []);
        all++;
        if (BRUSHOFF_LINES.includes(s.text)) { brush++; expect(s.names).toBeUndefined(); continue; }
        if (s.names === undefined) { neutral++; expect(templateOf([...NEUTRAL_LINES, ...CAR_LINES, ...CALLER_LINES], s.text), s.text).toBeDefined(); expect(s.car !== undefined).toBe(!NEUTRAL_LINES.includes(s.text)); continue; }
        gossips++;
        // true gossip, by a real link
        expect(s.names).not.toBe(i);
        expect(ring.level.has(s.names)).toBe(true);
        expect(tieKind(city, pop, i, s.names)).not.toBe('secret');
        expect(s.text).toContain(personName(pop, s.names));
      }
      expect(brush / all).toBeGreaterThan(0.35);
      expect(brush / all).toBeLessThan(0.55);
      expect(gossips / all).toBeGreaterThan(0.22);
      expect(gossips / all).toBeLessThan(0.45);
      expect(neutral / all).toBeGreaterThan(0.12);
      expect(neutral / all).toBeLessThan(0.35);
    });

    it('has about one in three of those who know no member brush the player off', () => {
      let silent = 0, brushing = 0;
      for (const ring of rings.slice(0, 6)) for (let i = 0; i < pop.count; i += 3) {
        if (ring.level.has(i) || pop.age[i] < 12 || ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret')) continue;
        const s = talk(city, pop, ring, i, []);
        expect(s.names).toBeUndefined();
        silent++;
        if (BRUSHOFF_LINES.includes(s.text)) brushing++;
      }
      expect(brushing / silent).toBeGreaterThan(0.28);
      expect(brushing / silent).toBeLessThan(0.39);
    }, 30_000);

    const partial = (c: Clue): boolean => c.names.kind !== 'person';

    it('puts a partial clue in every member home, the home of the one in charge too', () => {
      for (const ring of rings) for (const i of ring.members) expect(cluesOf(ring, i).some(partial), `member ${i}`).toBe(true);
    });

    it('plants a decoy in the home of the one in charge that ties nobody', () => {
      const forms = new Set<string>();
      for (const ring of rings) {
        const d = ring.decoy;
        expect(ring.level.has(d)).toBe(false);
        expect(pop.age[d]).toBeGreaterThanOrEqual(18);
        expect(tieKind(city, pop, d, ring.boss)).not.toBe('secret');
        expect(sameHome(d, ring.boss)).toBe(false);
        for (const m of ring.members) expect(personName(pop, d)).not.toBe(personName(pop, m));
        const decoys = cluesOf(ring, ring.boss).filter((c) => c.tie < 0);
        expect(decoys.length).toBe(1);
        const c = decoys[0], n = c.names;
        expect(c.owner).toBe(ring.boss);
        forms.add(n.kind);
        // the same words as a real partial clue
        expect(c.what).not.toContain(personName(pop, d));
        if (n.kind !== 'car') {
          expect(n.kind).toBe(byFirm(d) ? 'firm' : 'address');
          expect(c.what).toContain(firstOf(d));
        }
        expect(c.what).toContain(n.kind === 'car' ? n.spot.car.words : n.kind === 'firm' ? city.businesses[n.business].name : dwellingLabel(city.plots[pop.plot[d]], pop.dwelling[d]));
        expect(hasRealWord(c.what), c.what).toBe(false);
        // it settles like any other
        expect(identify(pop, ring, c.id, [])).toBeNull();
        expect(identify(pop, ring, c.id, [d])).toBe(d);
        expect(resolve(ring, c).found).toBe(d);
        // and confronting either end with it proves nothing
        const said = talk(city, pop, ring, d, [c.id]);
        expect(said.confirms).toBeUndefined();
        expect(said).toEqual(talk(city, pop, ring, d, []));
        expect(talk(city, pop, ring, ring.boss, [c.id]).confirms).toBeUndefined();
        for (const i of ring.members) expect(talk(city, pop, ring, i, [c.id]).confirms).toBeUndefined();
      }
      expect(forms.size).toBeGreaterThan(0);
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

    /** The businesses called what the clue text says (the longest name it holds). */
    const firmsShown = (what: string): number[] => {
      const name = city.businesses.map((b) => b.name).filter((n) => what.includes(n)).sort((a, b) => b.length - a.length)[0];
      return city.businesses.flatMap((b, k) => (b.name === name ? [k] : []));
    };

    /**
     * What the player sees at the address a clue gives, or on the staff lists of every business of the name it gives,
     * then `identify`. An address shows only who is in at the time of the visit: the player calls at 20:00, and again
     * the next evening (at 20:00 or 22:00 by turns) until someone of that first name is in. Returns the person, where the player found them and how
     * many extra calls it took.
     */
    function resolve(ring: Ring, c: Clue): { found: number; plot: number; revisits: number } {
      const n = c.names;
      if (n.kind === 'person') return { found: identify(pop, ring, c.id, [])!, plot: -1, revisits: 0 };
      if (n.kind === 'car') {
        // the one car on that street that looks like the clue: its keeper is on record
        const { car, space, ends, street, when } = n.spot, person = c.tie < 0 ? ring.decoy : ring.ties[c.tie].upper;
        let t = 1440 + 600;
        while (whereIs(city, pop, person, t) !== (when === 'weekdays' ? 'work' : 'home')) t += 60;
        const alike = city.streets.filter((s) => s.id === space.streetId && s.name === street).flatMap((s) => carsOn(city, s)).flatMap((s) => carIn(city, pop, ring, s, t) ?? []).filter((k) => k.words === car.words && k.plate.endsWith(ends));
        expect(alike.map((k) => k.id)).toEqual([car.id]);
        const keeper = keeperOf(city, pop, ring, alike[0])!;
        expect(identify(pop, ring, c.id, [keeper])).toBe(keeper);
        return { found: keeper, plot: city.plots.findIndex((p) => p.id === n.spot.plotId), revisits: 0 };
      }
      let seen: number[] = [], revisits = 0;
      if (n.kind === 'firm') seen = firmsShown(c.what).flatMap(staffIndices);
      else {
        const there = residentsOfPlot(city, pop, city.plots[n.plotIndex].id).find((d) => d.dwelling === n.dwelling)!
          .people.map((p) => indexOfId(p.id));
        for (let day = 0; day < 7; day++) {
          seen = there.filter((i) => whereIs(city, pop, i, at(day, day % 2 ? 22 : 20)) === 'home');
          revisits = day;
          if (seen.some((i) => firstOf(i) === n.first)) break;
        }
      }
      const matches = seen.filter((i) => firstOf(i) === n.first);
      expect(matches.length, c.what).toBe(1);
      expect(identify(pop, ring, c.id, seen)).toBe(matches[0]);
      const found = matches[0];
      const plot = n.kind === 'address' ? n.plotIndex : city.plots.findIndex((p) => p.id === city.businesses[pop.work[found]].plotId);
      return { found, plot, revisits };
    }

    /**
     * The fewest actions a player needs who follows only what is shown, trying every order. They search the home of
     * someone identified, find the person an indirect clue means, and confront someone identified with every clue they
     * hold at once, whenever suits them. Each journey, search, talk, staff list and repeat call is one action; the
     * detective starts at the case-file address, and guesses the right business first where two share a name. Downward
     * clues name people below, who are never needed on the way up, so they are left out of the search.
     */
    function play(ring: Ring): number {
      const up = (i: number) => ring.ties.findIndex((t) => t.lower === i);
      const chain: number[] = [];
      for (let i = ring.start; i !== ring.boss; i = ring.ties[up(i)].upper) chain.push(up(i));
      const resolved = new Map<string, { found: number; plot: number; revisits: number }>();
      interface State { place: number; identified: number[]; held: Clue[]; searched: string[]; confirmed: number[] }
      const queue: State[][] = [[{ place: pop.plot[ring.start], identified: [ring.start], held: [], searched: [], confirmed: [] }]];
      const done = new Set<string>();
      for (let cost = 0; cost < queue.length; cost++) {
        const bucket = queue[cost] ?? [];
        for (let q = 0; q < bucket.length; q++) {
          const s = bucket[q];
          const key = [s.place, [...s.identified].sort(), [...s.searched].sort(), [...s.confirmed].sort()].join('|');
          if (done.has(key)) continue;
          done.add(key);
          if (chain.every((k) => s.confirmed.includes(k) && s.identified.includes(ring.ties[k].lower) && s.identified.includes(ring.ties[k].upper))) return cost;
          const add = (place: number, extra: number, next: Partial<State>) => {
            const c = cost + (place !== s.place ? 1 : 0) + extra;
            (c === cost ? bucket : (queue[c] ??= [])).push({ ...s, place, ...next });
          };
          for (const i of s.identified) {
            const home = `${pop.plot[i]}|${pop.dwelling[i]}`;
            if (!s.searched.includes(home)) {
              expect(hasCause(pop, ring, pop.plot[i], pop.dwelling[i], s.identified)).toBe(true);
              add(pop.plot[i], 1, { searched: [...s.searched, home], held: [...s.held, ...cluesOf(ring, i).filter((c) => c.names.kind !== 'person')] });
            }
            const heard = everHome(i) ? talk(city, pop, ring, i, s.held.map((c) => c.id)).confirms ?? [] : [];
            const fresh = heard.map((x) => x.tie).filter((k) => !s.confirmed.includes(k));
            if (fresh.length) add(pop.plot[i], 1, { confirmed: [...s.confirmed, ...fresh] });
          }
          for (const c of s.held) {
            let r = resolved.get(c.id);
            if (!r) resolved.set(c.id, (r = resolve(ring, c)));
            if (!s.identified.includes(r.found)) add(r.plot, (c.names.kind === 'address' ? 0 : 1) + r.revisits, { identified: [...s.identified, r.found] });
          }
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
          for (const c of cluesOf(ring, i)) identified.add(resolve(ring, c).found);
        }
        // every member, and nobody else but the decoy
        expect([...identified].filter((i) => i !== ring.decoy).sort((a, b) => a - b)).toEqual(ring.members);
        expect(identified.has(ring.decoy)).toBe(true);
      }
    }, 30_000);
  });
}

describe('talk over fifty cases', () => {
  interface Said { templates: Set<string>; all: number; brush: number }
  let sample: { members: Said; others: Said; linked: Said } | undefined;
  /** What members, everyone else, and those of the others who know a member say with nothing held, in both cities. */
  function said() {
    if (sample) return sample;
    const fresh = (): Said => ({ templates: new Set(), all: 0, brush: 0 });
    const out = { members: fresh(), others: fresh(), linked: fresh() };
    for (const [seed, size] of [[2, 3000], [4, 4000]] as const) {
      const { city, pop, rings } = world(seed, size);
      for (const ring of rings) {
        const hear = (i: number, into: Said[]): void => {
          const text = talk(city, pop, ring, i, []).text;
          const template = templateOf(PLAIN, text);
          expect(template, text).toBeDefined();
          for (const x of into) { x.templates.add(template!); x.all++; if (BRUSHOFF_LINES.includes(text)) x.brush++; }
        };
        for (const i of ring.members) hear(i, [out.members]);
        for (let i = 0; i < pop.count; i += 3) {
          if (ring.level.has(i) || pop.age[i] < 12) continue;
          hear(i, ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret') ? [out.others, out.linked] : [out.others]);
        }
      }
    }
    return (sample = out);
  }

  it('has no line template that only members, or only non-members, say', () => {
    const all = [...PLAIN].sort();
    expect([...said().others.templates].sort()).toEqual(all);
    expect([...said().members.templates].sort()).toEqual(all);
  }, 240_000);

  it('has a member brush the player off no more than twice as often as someone who knows one', () => {
    const { members, linked } = said();
    expect(members.brush / members.all).toBeLessThanOrEqual(2 * (linked.brush / linked.all));
  }, 240_000);
});
