import { describe, expect, it } from 'vitest';
import { TAKEN_LINES, GONE_LINE, MOOD_LINES } from '../../src/game/cluedata';
import { cluesAt, cluesAtWork } from '../../src/game/evidence';
import { lastMorning } from '../../src/game/heat';
import { caseFile, play } from '../../src/game/play';
import type { Act, AnswerOf, GameAction, SearchAnswer, WhoAnswer } from '../../src/game/protocol';
import { cluesMoved, ENDS_AT, reactionAt, skippedTown, type Reaction } from '../../src/game/react';
import { buildRing, tieKind } from '../../src/game/ring';
import { whereIs } from '../../src/game/routine';
import { newState, record } from '../../src/game/state';
import type { Ring } from '../../src/game/types';
import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import { personId } from '../../src/people/register';

const DAY = 1440;
const city = generateCity(2, { size: 3000 });
const pop = buildPopulation(city);
const rings = Array.from({ length: 10 }, (_, c) => buildRing(city, pop, c));
const ring = rings[0];

const id = (i: number): string => personId(city, pop, i);
const homeKey = (i: number): number => pop.homeKey[pop.plot[i]] + pop.dwelling[i];
const homeOf = (i: number): string => `${city.plots[pop.plot[i]].id}|${pop.dwelling[i]}`;
const home = (i: number) => ({ plotId: city.plots[pop.plot[i]].id, dwelling: pop.dwelling[i] });
const bizId = (i: number): string => city.businesses[pop.work[i]].id;
const on = (d: number, h = 10): number => (d - 1) * DAY + h * 60;
const maxed = (over: Partial<Reaction> = {}): Reaction => ({ step: 3, since: 7 * 60, movedAt: 7 * 60, kept: new Set(), ...over });
const ask = <A extends Exclude<GameAction, { kind: 'newCase' }>>(r: Ring, a: A, force?: Reaction): AnswerOf<A> => play(city, pop, r, a, force) as AnswerOf<A>;
const found = (a: SearchAnswer): Exclude<SearchAnswer, { refused: string }> => {
  if ('refused' in a) throw new Error(a.refused);
  return a;
};
const everyone = Array.from({ length: pop.count }, (_, i) => i);
/** One person to a home, outside the ring, sharing no home with it and linked to none of it. */
const strangers = [...new Map(everyone.filter((i) => !ring.level.has(i) && !ring.members.some((m) => homeOf(m) === homeOf(i) || tieKind(city, pop, i, m) !== 'secret'))
  .map((i) => [homeOf(i), i])).values()];
/** `n` homes searched on day `d`: a loud day. */
const loud = (d: number, n: number): Act[] => strangers.slice(0, n).map((i) => ({ t: on(d), kind: 'search', target: homeOf(i) }));
const worker = ring.members.find((i) => i !== ring.boss && pop.work[i] >= 0)!;

describe('reactionAt', () => {
  it('is nothing with no acts, and nothing before the next 07:00', () => {
    expect(reactionAt(city, pop, ring, [], on(9))).toMatchObject({ step: 0, since: null, movedAt: null });
    expect(reactionAt(city, pop, ring, loud(1, 60), on(2, 7) - 1)).toMatchObject({ step: 0, since: null, movedAt: null });
  });

  it('notes the first 07:00 at which clues move and someone leaves, and keeps them after cooling', () => {
    expect(reactionAt(city, pop, ring, loud(1, 32), on(2))).toMatchObject({ step: 2, since: null, movedAt: on(2, 7) });
    expect(reactionAt(city, pop, ring, loud(1, 60), on(2))).toMatchObject({ step: 3, since: on(2, 7), movedAt: on(2, 7) });
    const later = reactionAt(city, pop, ring, loud(1, 60), on(12));
    expect(later).toMatchObject({ step: 0, since: on(2, 7), movedAt: on(2, 7) });
  });

  it('keeps the clues of a home searched before the move, and of none searched after', () => {
    const before: Act = { t: on(1, 8), kind: 'search', target: homeOf(worker) };
    const after: Act = { t: on(2, 8), kind: 'search', target: homeOf(worker) };
    const kept = reactionAt(city, pop, ring, [before, ...loud(1, 60)], on(3));
    expect(kept.kept.has(homeKey(worker))).toBe(true);
    expect(cluesMoved(pop, ring, worker, kept)).toBe(false);
    const late = reactionAt(city, pop, ring, [...loud(1, 60), after], on(3));
    expect(cluesMoved(pop, ring, worker, late)).toBe(true);
  });
});

describe('staying out', () => {
  /** Home hours from 07:00 to 23:00 in week `w`. */
  const hours = (r: Ring, i: number, step: number, w: number, where: 'home' | 'work'): number[] => {
    const out: number[] = [];
    for (let d = w * 7; d < (w + 1) * 7; d++) {
      for (let h = 7; h < 23; h++) if (whereIs(city, pop, i, d * DAY + h * 60, { ring: r, step, since: null }) === where) out.push(d * DAY + h * 60);
    }
    return out;
  };

  it('has members home less at steps 2 and 3, in the evenings and before nine only', () => {
    let at0 = 0, at2 = 0, at3 = 0;
    for (const r of rings) {
      for (const i of r.members) {
        const base = hours(r, i, 0, 0, 'home'), two = hours(r, i, 2, 0, 'home'), three = hours(r, i, 3, 0, 'home');
        at0 += base.length; at2 += two.length; at3 += three.length;
        for (const t of base.filter((t) => !two.includes(t) || !three.includes(t))) {
          const h = (t % DAY) / 60;
          expect(h < 9 || h >= 18, `${h}`).toBe(true);
        }
        for (const t of three) expect(base).toContain(t);
        expect(hours(r, i, 3, 0, 'work')).toEqual(hours(r, i, 0, 0, 'work'));
      }
    }
    expect(at2).toBeLessThan(at0 * 0.85);
    expect(at3).toBeLessThanOrEqual(at2);
  });

  it('leaves every member findable at least 3 hours a week, and everyone else alone', () => {
    for (const r of rings) {
      for (const i of r.members) {
        for (let w = 0; w < 3; w++) expect(hours(r, i, 3, w, 'home').length + hours(r, i, 3, w, 'work').length).toBeGreaterThanOrEqual(3);
      }
      for (const i of strangers.slice(0, 20)) expect(hours(r, i, 3, 0, 'home')).toEqual(hours(r, i, 0, 0, 'home'));
    }
  });
});

describe('occasional absences', () => {
  const four = generateCity(4, { size: 4000 });
  const worlds = [[city, pop], [four, buildPopulation(four)]] as const;
  /** The times of day at which a member can be extra away, and one by day. */
  const CALLS = [7 * 60 + 30, 12 * 60, 18 * 60 + 30, 20 * 60, 22 * 60 + 30];

  it('never makes being away on a call proof of membership', () => {
    for (const [c, p] of worlds) {
      const cases = Array.from({ length: 10 }, (_, k) => buildRing(c, p, k));
      // every seventh adult stands for the rest of the city
      const others = Array.from({ length: p.count }, (_, i) => i).filter((i) => i % 7 === 0 && p.age[i] >= 18);
      for (const call of CALLS) {
        const away = (i: number, r: Ring, step: number, d: number): boolean => {
          const w = whereIs(c, p, i, d * DAY + call, { ring: r, step, since: null });
          return w !== (p.work[i] >= 0 && call === 12 * 60 && d % 7 < 5 ? 'work' : 'home');
        };
        const rest = [0, 0];
        for (let d = 0; d < 7; d++) for (const i of others) { rest[1]++; if (away(i, cases[0], 0, d)) rest[0]++; }
        const nonMembers = rest[0] / rest[1];
        for (const step of [1, 2, 3]) {
          let gone = 0, all = 0;
          for (const r of cases) for (const i of r.members) for (let d = 0; d < 7; d++) { all++; if (away(i, r, step, d)) gone++; }
          const members = gone / all;
          console.log(`away at ${call / 60}h, seed ${c.seed}, step ${step}: members ${(100 * members).toFixed(1)}%, others ${(100 * nonMembers).toFixed(1)}%`);
          expect(nonMembers).toBeGreaterThan(0);
          expect(members / nonMembers, `seed ${c.seed} step ${step} at ${call}`).toBeLessThanOrEqual(4);
        }
      }
    }
  }, 60_000);

  it('has at least one in ten of the rest away some morning of a week, between 07:00 and 09:00', () => {
    for (const [c, p] of worlds) {
      const cases = Array.from({ length: 10 }, (_, k) => buildRing(c, p, k));
      const others = Array.from({ length: p.count }, (_, i) => i).filter((i) => i % 7 === 0 && p.age[i] >= 18 && !cases.some((r) => r.level.has(i)));
      const some = others.filter((i) => Array.from({ length: 7 }, (_, d) => whereIs(c, p, i, d * DAY + 7 * 60 + 30)).includes('out'));
      expect(some.length / others.length).toBeGreaterThanOrEqual(0.1);
    }
  }, 60_000);

  it('keeps children in, and the night', () => {
    for (let i = 0; i < pop.count; i += 7) for (let d = 0; d < 7; d++) {
      expect(whereIs(city, pop, i, d * DAY + 23 * 60 + 30)).toBe('home');
      if (pop.age[i] < 18) expect(whereIs(city, pop, i, d * DAY + 7 * 60 + 30)).toBe('home');
    }
  });
});

describe('moved clues', () => {
  const movers = ring.members.filter((i) => pop.work[i] >= 0);
  const clueIds = (i: number): string[] => cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]).filter((c) => c.owner === i).map((c) => c.id);

  it('takes them from the home to the workplace, and leaves those of a member with no job', () => {
    let moved = 0;
    for (const i of ring.members) {
      const at = cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i], maxed()).filter((c) => c.owner === i).map((c) => c.id);
      if (pop.work[i] < 0) { expect(at).toEqual(clueIds(i)); continue; }
      expect(at).toEqual([]);
      const work = cluesAtWork(city, pop, ring, pop.work[i], maxed()).filter((c) => c.owner === i).map((c) => c.id);
      expect(work).toEqual(clueIds(i));
      moved += work.length;
    }
    expect(moved).toBeGreaterThan(0);
    for (const i of movers) for (const c of cluesAtWork(city, pop, ring, pop.work[i], maxed())) expect(pop.work[c.owner]).toBe(pop.work[i]);
  });

  it('leaves them where the home was already searched', () => {
    const react = maxed({ kept: new Set([homeKey(worker)]) });
    expect(cluesAt(city, pop, ring, pop.plot[worker], pop.dwelling[worker], react)).toEqual(cluesAt(city, pop, ring, pop.plot[worker], pop.dwelling[worker]));
    expect(cluesAtWork(city, pop, ring, pop.work[worker], react).filter((c) => c.owner === worker)).toEqual([]);
  });

  it('leaves a sign in the home that something was taken away, which is no clue', () => {
    const q = { kind: 'search' as const, ...home(worker), identified: [id(worker)], t: on(2), acts: [] as Act[] };
    const view = found(ask(ring, q, maxed()));
    expect(view.clues.filter((c) => c.owner.id === id(worker))).toEqual([]);
    const signs = view.things.filter((t) => TAKEN_LINES.includes(t.what));
    expect(signs.length).toBeGreaterThan(0);
    expect(signs.every((s) => s.taken === true)).toBe(true);
    expect(signs.every((s) => s.clue === undefined && view.rooms.some((r) => r.id === s.room))).toBe(true);
    expect(found(ask(ring, q)).things.filter((t) => TAKEN_LINES.includes(t.what))).toEqual([]);
    // nothing moves in the home of someone outside the ring
    const other = strangers[0];
    expect(cluesAt(city, pop, ring, pop.plot[other], pop.dwelling[other], maxed())).toEqual([]);
  });

  it('leaves one sign for each person whose things were moved, however many share the home', () => {
    let shared = 0;
    for (let c = 0; c < 200; c++) {
      const r = buildRing(city, pop, c);
      const movedIn = r.members.filter((i) => pop.work[i] >= 0 && cluesAt(city, pop, r, pop.plot[i], pop.dwelling[i]).some((x) => x.owner === i));
      for (const i of movedIn) {
        const there = movedIn.filter((m) => homeOf(m) === homeOf(i));
        if (there.length < 2) continue;
        const view = found(ask(r, { kind: 'search', ...home(i), identified: there.map(id), t: on(2), acts: [] }, maxed()));
        expect(view.things.filter((t) => t.taken).map((t) => t.owner).sort()).toEqual([...there].sort());
        shared++;
      }
    }
    expect(shared).toBeGreaterThan(0);
  }, 30_000);

  it('shows nothing moved in the answer to the day that caused it', () => {
    const q = { kind: 'search' as const, ...home(worker), identified: [id(worker)] };
    const now = ask(ring, { ...q, t: on(1, 20), acts: loud(1, 60) });
    expect(found(now).things).toEqual(found(ask(ring, { ...q, t: on(1, 20), acts: [] as Act[] })).things);
    const next = found(ask(ring, { ...q, t: on(2), acts: loud(1, 60) }));
    expect(next.things.some((t) => TAKEN_LINES.includes(t.what))).toBe(true);
    expect(next.mood).toBe(MOOD_LINES[3]);
    expect(lastMorning(on(2))).toBe(on(2, 7));
  });
});

describe('searching premises', () => {
  const s = newState(caseFile(city, pop, ring), 2, 3000);
  const q = (identified: string[], businessId = bizId(worker)) => ({ kind: 'premises' as const, businessId, identified, t: on(2), acts: [] as Act[] });

  it('is refused without a known worker there, at no cost', () => {
    const stranger = strangers.find((i) => pop.work[i] !== pop.work[worker])!;
    for (const a of [q([]), q([id(stranger)]), q([id(worker)], 'nowhere')]) {
      const answer = ask(ring, a, maxed());
      expect(answer).toEqual({ refused: expect.any(String), mood: MOOD_LINES[3] });
      expect(record(s, a, answer)).toBe(s);
    }
  });

  it('shows the moved clues to one with cause, takes an hour and is noted', () => {
    const a = q([id(worker)]);
    const view = found(ask(ring, a, maxed()));
    const want = cluesAtWork(city, pop, ring, pop.work[worker], maxed()).map((c) => c.id);
    expect(view.clues.map((c) => c.id)).toEqual(want);
    expect(want.length).toBeGreaterThan(0);
    expect(view.things.map((t) => t.clue)).toEqual(want);
    for (const t of view.things) {
      expect(view.rooms.some((r) => r.id === t.room)).toBe(true);
      expect(view.people.some((p) => p.index === t.owner)).toBe(true);
    }
    expect(view.plotId).toBe(city.businesses[pop.work[worker]].plotId);
    const after = record(s, a, view);
    expect(after.t).toBe(s.t + 60);
    expect(after.acts).toEqual([{ t: s.t, kind: 'premises', target: bizId(worker) }]);
    expect(Object.keys(after.clues).sort()).toEqual([...want].sort());
  });

  it('shows nothing before anything has moved', () => {
    expect(found(ask(ring, q([id(worker)]))).clues).toEqual([]);
  });
});

describe('skipping town', () => {
  const since = on(2, 7);

  it('takes one member, never the boss, for two or three days from the morning it got that hot', () => {
    const gone = new Set<number>();
    for (let c = 0; c < 30; c++) {
      const r = buildRing(city, pop, c);
      expect(skippedTown(r, on(9), null)).toBeNull();
      const who = skippedTown(r, since, since)!;
      expect(r.members).toContain(who);
      expect(who).not.toBe(r.boss);
      gone.add(who);
      expect(skippedTown(r, since - 1, since)).toBeNull();
      let end = since;
      while (skippedTown(r, end, since) !== null) { expect(skippedTown(r, end, since)).toBe(who); end += 60; }
      expect([2 * DAY, 3 * DAY]).toContain(end - since);
      for (let t = since; t < end; t += 60) expect(whereIs(city, pop, who, t, { ring: r, step: 3, since })).toBe('out');
    }
    expect(gone.size).toBeGreaterThan(5);
  });

  it('has them back at least 3 days before the end, or not leave at all', () => {
    for (const r of rings) {
      for (let d = 1; d <= 10; d++) {
        for (let t = on(d, 7); t < ENDS_AT; t += 60) if (skippedTown(r, t, on(d, 7)) !== null) expect(t).toBeLessThan(ENDS_AT - 3 * DAY);
      }
      expect(skippedTown(r, on(8, 7), on(8, 7))).toBeNull();
    }
  });

  it('is said at their home and workplace', () => {
    const who = skippedTown(ring, since, since)!;
    const react = maxed({ since });
    const at = (plotId: string, t: number): WhoAnswer => ask(ring, { kind: 'who', plotId, t, held: [], acts: [] }, react);
    const atHome = at(home(who).plotId, since + 60).homes.find((h) => h.dwelling === pop.dwelling[who])!;
    expect(atHome.usuallyIn).toContain(GONE_LINE);
    expect(atHome.people.map((p) => p.id)).not.toContain(id(who));
    if (pop.work[who] >= 0) {
      const firm = at(city.businesses[pop.work[who]].plotId, since + 4 * 60).works.find((w) => w.businessId === bizId(who))!;
      expect(firm.usuallyIn).toContain(GONE_LINE);
    }
    expect(at(home(who).plotId, on(9)).homes.flatMap((h) => h.usuallyIn)).not.toContain(GONE_LINE);
  });
});
