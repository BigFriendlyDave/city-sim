import { describe, expect, it } from 'vitest';
import { makeRng } from '../../src/core/rng';
import { MOOD_LINES } from '../../src/game/cluedata';
import { BASE, BUSY_COOLING, heatAt, lastMorning, moodStep } from '../../src/game/heat';
import { play } from '../../src/game/play';
import type { Act } from '../../src/game/protocol';
import { buildRing, tieKind } from '../../src/game/ring';
import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import { personId } from '../../src/people/register';

const DAY = 1440;
const city = generateCity(2, { size: 3000 });
const pop = buildPopulation(city);
const ring = buildRing(city, pop, 0);

const id = (i: number): string => personId(city, pop, i);
const homeOf = (i: number): string => `${city.plots[pop.plot[i]].id}|${pop.dwelling[i]}`;
const heat = (acts: Act[], t: number): number => heatAt(city, pop, ring, acts, t);
/** A time on day `d` (1 is the first). */
const on = (d: number, h = 10): number => (d - 1) * DAY + h * 60;
const talk = (t: number, i: number): Act => ({ t, kind: 'talk', target: id(i) });
const search = (t: number, i: number): Act => ({ t, kind: 'search', target: homeOf(i) });

const member = ring.start;
const everyone = Array.from({ length: pop.count }, (_, i) => i);
const outsider = (linked: boolean): number => everyone.find((i) => !ring.level.has(i) && ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret') === linked)!;

describe('lastMorning', () => {
  it('is the most recent 07:00 at or before t', () => {
    expect(lastMorning(on(2, 7))).toBe(on(2, 7));
    expect(lastMorning(on(2, 7) - 1)).toBe(on(1, 7));
    expect(lastMorning(on(2, 23))).toBe(on(2, 7));
    expect(lastMorning(on(5, 0))).toBe(on(4, 7));
    expect(lastMorning(9 * 60)).toBe(7 * 60);
    expect(lastMorning(0)).toBe(7 * 60 - DAY);
  });
});

const linkedTo = (i: number): boolean => ring.members.some((m) => tieKind(city, pop, i, m) !== 'secret');
/** People outside the ring with no link to it, one to a home, whose home holds no member. */
const strangers = [...new Map(everyone.filter((i) => !ring.level.has(i) && !linkedTo(i) && !ring.members.some((m) => homeOf(m) === homeOf(i)))
  .map((i) => [homeOf(i), i])).values()];
/**
 * What `acts`, all on day 1, add before cooling: two talks to strangers make up for the day's cooling, so that the
 * floor at nothing hides no difference.
 */
const gain = (acts: Act[]): number => heat([talk(on(1, 8), strangers[0]), talk(on(1, 8), strangers[1]), ...acts], on(2));

describe('heat', () => {
  it('is nothing with no acts', () => {
    expect(heat([], on(1))).toBe(0);
    expect(heat([], on(10, 22))).toBe(0);
  });

  it('rises with confronting a member, more without a clue against them', () => {
    const blind = gain([talk(on(1), member)]);
    const searchOnly = gain([search(on(1), member)]);
    const armed = gain([search(on(1), member), talk(on(1, 12), member)]) - searchOnly;
    expect(armed).toBeGreaterThan(0);
    expect(armed).toBeLessThan(blind);
    // a search made afterwards arms nothing
    expect(gain([talk(on(1), member), search(on(1, 12), member)])).toBe(blind + searchOnly);
  });

  it('counts a search of the other end of a tie as holding the clue', () => {
    const tie = ring.ties.find((t) => t.lower === ring.start)!;
    const talked = (searched: number): number => gain([search(on(1), searched), talk(on(1, 12), ring.start)]) - gain([search(on(1), searched)]);
    expect(talked(tie.upper)).toBe(talked(ring.start));
  });

  it('counts a search of the workplace a member moved their clues to as holding them, but not their emptied home', () => {
    const boxes = Array.from(strangers.slice(0, 32), (i) => search(on(1), i));
    const who = ring.members.find((i) => pop.work[i] >= 0)!;
    const premises: Act = { t: on(2), kind: 'premises', target: city.businesses[pop.work[who]].id };
    // someone spoken to on day 2 either way, so that day cools alike with and without the rest
    const rise = (extra: Act[]): number => {
      const before = [...boxes, talk(on(2, 8), strangers[40]), ...extra];
      return heat([...before, talk(on(2, 12), who)], on(3)) - heat(before, on(3));
    };
    const blind = rise([]);
    expect(rise([premises])).toBeLessThan(blind);
    expect(rise([search(on(2), who)])).toBe(blind);
  });

  it('marks nobody held by a premises search whose clues stayed at home, beyond what the home search did', () => {
    const who = ring.members.find((i) => pop.work[i] >= 0)!;
    const before = [search(on(1), who), ...strangers.slice(0, 32).map((i) => search(on(1), i)), talk(on(2, 8), strangers[40])];
    const premises: Act = { t: on(2), kind: 'premises', target: city.businesses[pop.work[who]].id };
    const rise = (extra: Act[]): number => heat([...before, ...extra, talk(on(2, 12), who)], on(3)) - heat([...before, ...extra], on(3));
    expect(rise([premises])).toBe(rise([]));
  });

  it('adds a little for searching any premises, once a day for each business, and counts the day as busy', () => {
    const premises = (b: number, d = 1, h = 10): Act => ({ t: on(d, h), kind: 'premises', target: city.businesses[b].id });
    const memberFirm = pop.work[ring.members.find((i) => pop.work[i] >= 0)!];
    const otherFirm = city.businesses.findIndex((_, b) => !ring.members.some((i) => pop.work[i] === b));
    const one = gain([premises(otherFirm)]);
    expect(one).toBe(gain([talk(on(1), strangers[2])]));
    expect(gain([premises(memberFirm)])).toBe(one);
    expect(gain([premises(otherFirm), premises(otherFirm, 1, 12)])).toBe(one);
    expect(gain([premises(otherFirm), premises(memberFirm)])).toBe(2 * one);
    expect(gain([{ t: on(1), kind: 'premises', target: 'nowhere' }])).toBe(0);
    // a day with only a premises search cools as a busy one does
    const boxes = strangers.slice(0, 32).map((i) => search(on(1), i));
    expect(heat([...boxes, premises(otherFirm, 2)], on(3))).toBe(heat(boxes, on(2)) + BASE - BUSY_COOLING);
  });

  it('adds a little for any talk or search, and more for asking someone linked to a member', () => {
    const other = gain([talk(on(1), strangers[2])]);
    expect(other).toBeGreaterThan(0);
    expect(gain([search(on(1), strangers[2])])).toBe(other);
    const linked = gain([talk(on(1), outsider(true))]);
    expect(linked).toBeGreaterThan(other);
    expect(linked).toBeLessThan(gain([talk(on(1), member)]));
    expect(gain([{ t: on(1), kind: 'staff', target: city.businesses[0].id }])).toBe(0);
    // a history that names nothing real is simply nothing
    expect(gain([{ t: on(1), kind: 'talk', target: 'nobody' }, { t: on(1), kind: 'search', target: 'nowhere' }])).toBe(0);
  });

  it('counts the same talk or search once a day, and what is for a member once in the case', () => {
    for (const a of [talk(on(1), member), search(on(1), member), talk(on(1), outsider(true)), talk(on(1), strangers[2])]) {
      expect(gain([a, { ...a, t: on(1, 15) }])).toBe(gain([a]));
    }
    // other business on two days: what differs is what a repeat of the next day adds
    const busy = (d: number): Act[] => [0, 1, 2, 3].map((k) => talk(on(d, 8), strangers[10 + 4 * d + k]));
    const added = (first: Act, again: Act[]): number => heat([...busy(1), first, ...busy(2), ...again], on(3)) - heat([...busy(1), first, ...busy(2)], on(3));
    const plain = added(talk(on(1), strangers[2]), [talk(on(2), strangers[2])]);
    expect(plain).toBeGreaterThan(0);
    expect(added(talk(on(1), member), [talk(on(2), member)])).toBe(plain);
    expect(added(search(on(1), member), [search(on(2), member)])).toBe(plain);
    expect(added(talk(on(1), outsider(true)), [talk(on(2), outsider(true))])).toBe(plain);
  });

  it('cools on each whole day without such an act', () => {
    const acts = ring.members.slice(0, 5).map((m, k) => talk(on(1, 10 + k), m));
    const days = [2, 3, 4, 5, 6, 30].map((d) => heat(acts, on(d)));
    expect(days[0]).toBeGreaterThan(0);
    expect(days[1]).toBeLessThan(days[0]);
    for (let k = 1; k < days.length; k++) expect(days[k]).toBeLessThanOrEqual(days[k - 1]);
    expect(days[days.length - 1]).toBe(0);
  });

  it('reaches the third mood on day 4 to 6 at a steady pace of a search and two confrontations a day', () => {
    // each day a new member's home, a talk with them, and a talk with another not yet met
    const n = ring.members.length;
    const acts = Array.from({ length: 9 }, (_, k) => [
      search(on(k + 1), ring.members[k]), talk(on(k + 1, 11), ring.members[k]), talk(on(k + 1, 12), ring.members[(k + 9) % n]),
    ]).flat();
    const first = [2, 3, 4, 5, 6, 7, 8, 9].find((d) => moodStep(heat(acts, on(d))) >= 2)!;
    expect(first).toBeGreaterThanOrEqual(4);
    expect(first).toBeLessThanOrEqual(6);
  });

  it('is capped, so that lying low still tells', () => {
    const acts = ring.members.flatMap((m, k) => [talk(on(1) + 2 * k, m), search(on(1) + 2 * k + 1, m)]);
    expect(moodStep(heat(acts, on(2)))).toBe(3);
    expect(moodStep(heat(acts, on(5)))).toBeLessThan(3);
  });

  it('counts nothing done since the last 07:00', () => {
    const acts = [talk(on(2, 7), member), search(on(2, 12), member)];
    expect(heat(acts, on(2, 22))).toBe(0);
    expect(heat(acts, on(3, 7) - 1)).toBe(0);
    expect(heat(acts, on(3, 7))).toBeGreaterThan(0);
  });
});

describe('the mood tells nothing of one person', () => {
  const homes = [...new Set(everyone.map(homeOf))];
  const residents = new Map(homes.map((h) => [h, [] as number[]]));
  for (const i of everyone) residents.get(homeOf(i))!.push(i);
  const mornings = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const hottest = (acts: Act[]): number => Math.max(...mornings.map((d) => moodStep(heat(acts, on(d)))));
  const days = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  /** Ways of spreading the same business over the case: every day, every third day, or all at once. */
  const spreads = [days, [1, 4, 7], [1], [9]];

  it('never leaves the first mood for one person and their home, however often and whenever', () => {
    for (const i of everyone) {
      for (const on_ of spreads) {
        const talkFirst = on_.flatMap((d) => [talk(on(d, 9), i), talk(on(d, 10), i), search(on(d, 11), i), search(on(d, 12), i)]);
        const searchFirst = on_.flatMap((d) => [search(on(d, 9), i), talk(on(d, 10), i)]);
        expect(hottest(talkFirst), `person ${i}`).toBe(0);
        expect(hottest(searchFirst), `person ${i}`).toBe(0);
      }
    }
  }, 120_000);

  it('never leaves the first mood for one household, everyone in it asked and the home searched', () => {
    for (const [home, people] of residents) {
      for (const on_ of spreads) {
        const acts = on_.flatMap((d) => [...people.map((i) => talk(on(d, 9), i)), search(on(d, 12), people[0])]);
        expect(hottest(acts), home).toBe(0);
      }
    }
  }, 120_000);

  it('is, after two talks with anyone and the same five other talks, the same for members and the rest', () => {
    const r = makeRng(99);
    const others = everyone.filter((i) => !ring.level.has(i));
    let same = 0, all = 0;
    for (let k = 0; k < 40; k++) {
      // the background: five ordinary people, linked or not as chance has it
      const bg = Array.from({ length: 5 }, (_, j) => talk(on(1, 9 + j), r.pick(others)));
      const when = r.int(0, 1) ? [on(1, 15), on(1, 16)] : [on(1, 15), on(2, 15)];
      const mood = (x: number): string => [2, 3].map((d) => moodStep(heat([...bg, talk(when[0], x), talk(when[1], x)].sort((a, b) => a.t - b.t), on(d)))).join();
      for (const m of ring.members) { all++; if (mood(m) === mood(r.pick(others))) same++; }
    }
    expect(same / all).toBeGreaterThanOrEqual(0.95);
  });
});

describe('the mood', () => {
  it('has four steps, rising with heat', () => {
    expect(MOOD_LINES.length).toBe(4);
    expect(new Set(MOOD_LINES).size).toBe(4);
    const steps = Array.from({ length: 200 }, (_, h) => moodStep(h));
    expect(steps[0]).toBe(0);
    expect(steps[199]).toBe(3);
    for (let h = 1; h < steps.length; h++) expect(steps[h] - steps[h - 1]).toBeGreaterThanOrEqual(0);
    expect(new Set(steps).size).toBe(4);
  });

  it('is the same whatever was done since the last 07:00, the action answered included', () => {
    const r = makeRng(12345);
    const random = (from: number, to: number): Act => {
      const t = r.int(from, to), i = r.pick(ring.members);
      return r.int(0, 1) ? talk(t, i) : search(t, i);
    };
    const some = (n: number, from: number, to: number): Act[] => Array.from({ length: n }, () => random(from, to)).sort((a, b) => a.t - b.t);
    const moods = new Set<string>();
    for (let k = 0; k < 50; k++) {
      const t = on(r.int(2, 8), r.int(7, 22));
      const morning = lastMorning(t);
      const before = some(r.int(0, 60), 0, morning - 1);
      const a = [...before, ...some(r.int(0, 6), morning, t)], b = [...before, ...some(r.int(1, 6), morning, t)];
      const moodOf = (acts: Act[]): string => (play(city, pop, ring, { kind: 'talk', personId: id(member), held: [], t, acts }) as { mood: string }).mood;
      expect(heat(a, t)).toBe(heat(b, t));
      expect(moodOf(a)).toBe(moodOf(b));
      expect(moodOf(a)).toBe(moodOf(before));
      expect(moodOf(a)).toBe(MOOD_LINES[moodStep(heat(before, t))]);
      moods.add(moodOf(a));
    }
    expect(moods.size).toBeGreaterThan(1);
  });

  it('is on every answer arm', () => {
    const t = on(1), acts: Act[] = [];
    const answers = [
      play(city, pop, ring, { kind: 'who', plotId: city.plots[0].id, t, held: [], acts }),
      play(city, pop, ring, { kind: 'talk', personId: id(member), held: [], t, acts }),
      play(city, pop, ring, { kind: 'search', plotId: city.plots[pop.plot[member]].id, dwelling: pop.dwelling[member], identified: [], t, acts }),
      play(city, pop, ring, { kind: 'search', plotId: 'nowhere', dwelling: 0, identified: [], t, acts }),
      play(city, pop, ring, { kind: 'search', plotId: city.plots[pop.plot[ring.boss]].id, dwelling: pop.dwelling[ring.boss], identified: [], t, acts }),
      play(city, pop, ring, { kind: 'staff', businessId: city.businesses[0].id, held: [], t, acts }),
    ] as { mood: string }[];
    for (const a of answers) expect(a.mood).toBe(MOOD_LINES[0]);
  });
});
