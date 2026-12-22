import { describe, expect, it } from 'vitest';
import { makeRng } from '../../src/core/rng';
import { MOOD_LINES } from '../../src/game/cluedata';
import { heatAt, lastMorning, moodStep } from '../../src/game/heat';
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
const quietHome = everyone.find((i) => !ring.members.some((m) => homeOf(m) === homeOf(i)))!;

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

describe('heat', () => {
  it('is nothing with no acts', () => {
    expect(heat([], on(1))).toBe(0);
    expect(heat([], on(10, 22))).toBe(0);
  });

  it('rises with confronting a member, more without a clue against them', () => {
    const blind = heat([talk(on(1), member)], on(2));
    expect(blind).toBeGreaterThan(0);
    const searchOnly = heat([search(on(1), member)], on(2));
    expect(searchOnly).toBeGreaterThan(0);
    const armed = heat([search(on(1), member), talk(on(1, 12), member)], on(2)) - searchOnly;
    expect(armed).toBeGreaterThan(0);
    expect(armed).toBeLessThan(blind);
    // a search made afterwards arms nothing
    expect(heat([talk(on(1), member), search(on(1, 12), member)], on(2))).toBe(blind + searchOnly);
  });

  it('counts a search of the other end of a tie as holding the clue', () => {
    const tie = ring.ties.find((t) => t.lower === ring.start)!;
    const before = heat([search(on(1), tie.upper)], on(2));
    expect(heat([search(on(1), tie.upper), talk(on(1, 12), ring.start)], on(2)) - before)
      .toBe(heat([search(on(1), ring.start), talk(on(1, 12), ring.start)], on(2)) - heat([search(on(1), ring.start)], on(2)));
  });

  it('rises a little with asking someone linked to a member, and not at all otherwise', () => {
    const linked = heat([talk(on(1), outsider(true))], on(2));
    expect(linked).toBeGreaterThan(0);
    expect(linked).toBeLessThan(heat([talk(on(1), member)], on(2)));
    expect(heat([talk(on(1), outsider(false))], on(2))).toBe(0);
    expect(heat([search(on(1), quietHome)], on(2))).toBe(0);
    expect(heat([{ t: on(1), kind: 'staff', target: city.businesses[0].id }], on(2))).toBe(0);
    // a history that names nothing real is simply nothing
    expect(heat([{ t: on(1), kind: 'talk', target: 'nobody' }, { t: on(1), kind: 'search', target: 'nowhere' }], on(2))).toBe(0);
  });

  it('cools on each whole day without such an act', () => {
    const acts = [search(on(1), member), talk(on(1, 11), member), talk(on(1, 12), member), talk(on(1, 13), member)];
    const days = [2, 3, 4, 5, 6, 12].map((d) => heat(acts, on(d)));
    expect(days[1]).toBeLessThan(days[0]);
    for (let k = 1; k < days.length; k++) expect(days[k]).toBeLessThanOrEqual(days[k - 1]);
    expect(days[days.length - 1]).toBe(0);
  });

  it('reaches the third mood on day 4 to 6 at a steady pace of a search and a talk or two a day', () => {
    const day = (d: number, talks: number): Act[] => [search(on(d), member), ...Array.from({ length: talks }, (_, k) => talk(on(d, 11 + k), member))];
    for (const talks of [1, 2]) {
      const acts = Array.from({ length: 9 }, (_, k) => day(k + 1, talks)).flat();
      const first = [2, 3, 4, 5, 6, 7, 8, 9].find((d) => moodStep(heat(acts, on(d))) >= 2)!;
      expect(first).toBeGreaterThanOrEqual(4);
      expect(first).toBeLessThanOrEqual(6);
    }
  });

  it('is capped, so that lying low still tells', () => {
    const acts = Array.from({ length: 100 }, (_, k) => talk(on(1) + k, member));
    expect(moodStep(heat(acts, on(2)))).toBe(3);
    expect(moodStep(heat(acts, on(5)))).toBeLessThan(3);
    expect(heat(acts, on(2))).toBeLessThan(50);
  });

  it('counts nothing done since the last 07:00', () => {
    const acts = [talk(on(2, 7), member), search(on(2, 12), member)];
    expect(heat(acts, on(2, 22))).toBe(0);
    expect(heat(acts, on(3, 7) - 1)).toBe(0);
    expect(heat(acts, on(3, 7))).toBeGreaterThan(0);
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
      const before = some(r.int(0, 8), 0, morning - 1);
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
