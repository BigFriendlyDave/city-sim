import { describe, expect, it } from 'vitest';
import { cluesAt } from '../../src/game/evidence';
import { caseFile, play } from '../../src/game/play';
import type { AnswerOf, GameAction, SearchAnswer, StaffAnswer, WhoAnswer } from '../../src/game/protocol';
import { buildRing } from '../../src/game/ring';
import { whereIs } from '../../src/game/routine';
import { advance, canAct, chainTo, newState, provenTies, record, travel, waitUntilMorning, type CaseState } from '../../src/game/state';
import type { Ring } from '../../src/game/types';
import { generateCity } from '../../src/gen/city';
import { personIndex, plotIndex } from '../../src/people/query';
import { buildPopulation } from '../../src/people/population';
import { personId } from '../../src/people/register';

const SEED = 2, SIZE = 3000;
const city = generateCity(SEED, { size: SIZE });
const pop = buildPopulation(city);
const ask = <A extends Exclude<GameAction, { kind: 'newCase' }>>(ring: Ring, a: A): AnswerOf<A> => play(city, pop, ring, a) as AnswerOf<A>;
const idOf = (i: number): string => personId(city, pop, i);
const plotOf = (i: number): string => city.plots[pop.plot[i]].id;
const found = (a: SearchAnswer): Exclude<SearchAnswer, { refused: string }> => {
  if ('refused' in a) throw new Error(a.refused);
  return a;
};
/** The first hour from the second evening at which person i is at `where`. */
const when = (i: number, where: 'home' | 'work'): number => {
  for (let t = 1440 + 7 * 60; t < 15 * 1440; t += 60) if (whereIs(city, pop, i, t) === where && t % 1440 < 23 * 60 && t % 1440 >= 7 * 60) return t;
  throw new Error('never');
};

/** Plays a case as the page would, knowing only the answers. */
function playThrough(ring: Ring): CaseState {
  let s = newState(caseFile(city, pop, ring), SEED, SIZE);
  const act = <A extends Exclude<GameAction, { kind: 'newCase' }>>(a: A): AnswerOf<A> => {
    if (!canAct(s).ok) s = waitUntilMorning(s);
    const answer = ask(ring, a);
    s = record(s, a, answer);
    return answer;
  };
  const held = (): string[] => Object.keys(s.clues);
  /** Ask who is in at a person's home at an hour when they are, and talk to them. */
  const confront = (id: string): void => {
    const i = personIndex(city, pop, id);
    s = advance(s, Math.max(0, when(i, 'home') - (s.t % 10080)));
    for (let tries = 0; tries < 2000; tries++, s = advance(s, 60)) {
      if (!canAct(s).ok) s = waitUntilMorning(s);
      const w = act({ kind: 'who', plotId: plotOf(i), t: s.t, held: held() });
      if (w.homes.some((h) => h.people.some((p) => p.id === id))) { act({ kind: 'talk', personId: id, held: held() }); return; }
    }
    throw new Error(`never found ${id}`);
  };
  const searched = new Set<string>();
  for (let round = 0; round < 8; round++) {
    for (const id of Object.keys(s.people)) {
      const i = personIndex(city, pop, id), home = `${plotOf(i)}|${pop.dwelling[i]}`;
      if (searched.has(home)) continue;
      searched.add(home);
      found(act({ kind: 'search', plotId: plotOf(i), dwelling: pop.dwelling[i], identified: Object.keys(s.people) }));
    }
    for (const c of Object.values(s.clues)) {
      if (c.about || c.target) continue;
      if (c.firm) {
        for (const b of city.businesses.filter((x) => x.name === c.firm)) act({ kind: 'staff', businessId: b.id, held: held() });
      } else {
        for (let t = s.t; !s.clues[c.id].target && t < s.t + 14 * 1440; t += 60) act({ kind: 'who', plotId: c.address!.plotId, t, held: held() });
      }
      expect(s.clues[c.id].target, c.what).not.toBeNull();
    }
    for (const c of Object.values(s.clues)) if (!c.confirmed) confront(c.owner.id);
  }
  return s;
}

describe('a case played through the worker answers', () => {
  for (const caseSeed of [0, 1, 2]) {
    it(`case ${caseSeed} can be won`, () => {
      const ring = buildRing(city, pop, caseSeed);
      let s = playThrough(ring);
      const boss = idOf(ring.boss);
      const chain = chainTo(s, boss)!;
      expect(chain.length).toBe(4);
      expect(chain[0]).toBe(idOf(ring.start));
      const a = { kind: 'accuse', personId: boss, chain, confirmedClues: Object.values(s.clues).filter((c) => c.confirmed).map((c) => c.id) } as const;
      // the case may have run long in this clumsy player: give it its day back to accuse
      s = { ...s, over: null, t: 1440 + 600 };
      expect(record(s, a, ask(ring, a)).over).toBe('won');
      // every proven tie is a real one
      for (const t of provenTies(s)) {
        const x = personIndex(city, pop, t.a), y = personIndex(city, pop, t.b);
        expect(ring.ties.some((r) => (r.lower === x && r.upper === y) || (r.lower === y && r.upper === x))).toBe(true);
      }
    }, 60_000);
  }
});

describe('the answers', () => {
  const ring = buildRing(city, pop, 0);
  const home = (i: number) => ({ plotId: plotOf(i), dwelling: pop.dwelling[i] });
  const startSearch = () => found(ask(ring, { kind: 'search', ...home(ring.start), identified: [] }));

  it('refuses a search without cause, at no cost', () => {
    const boss = ask(ring, { kind: 'search', ...home(ring.boss), identified: [] });
    expect(boss).toEqual({ refused: expect.any(String) });
    const s = newState(caseFile(city, pop, ring), SEED, SIZE);
    expect(record(s, { kind: 'search', ...home(ring.boss), identified: [] }, boss)).toBe(s);
    expect(ask(ring, { kind: 'search', plotId: 'nowhere', dwelling: 0, identified: [] })).toEqual({ refused: expect.any(String) });
  });

  it('puts every clue of the home among its things, owned by one who lives there', () => {
    for (const i of ring.members) {
      const view = found(ask(ring, { kind: 'search', ...home(i), identified: [idOf(i)] }));
      const planted = cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]);
      expect(view.things.filter((t) => t.clue).map((t) => t.clue).sort()).toEqual(planted.map((c) => c.id).sort());
      for (const c of view.clues) {
        const thing = view.things.find((t) => t.clue === c.id)!;
        expect(thing.what).toBe(c.what);
        expect(view.people.find((p) => p.index === thing.owner)!.id).toBe(c.owner.id);
        expect(view.rooms.some((r) => r.id === thing.room)).toBe(true);
        // a partial clue gives no more than its words do
        if (!c.about) expect(c.what).toContain(c.firm ?? c.address!.label);
      }
    }
  });

  it('identifies a firm clue from that staff list alone', () => {
    let checked = 0;
    for (const i of ring.members) {
      for (const c of found(ask(ring, { kind: 'search', ...home(i), identified: [idOf(i)] })).clues) {
        if (!c.firm) continue;
        const held = [c.id];
        const lists = city.businesses.map((b) => ({ b, a: ask(ring, { kind: 'staff', businessId: b.id, held }) as StaffAnswer }));
        const hits = lists.filter((l) => l.a.identified.length);
        expect(hits.map((l) => l.b.name)).toEqual([c.firm]);
        const other = lists.find((l) => l.b.name !== c.firm && l.a.people.length)!;
        expect(other.a.identified).toEqual([]);
        const person = hits[0].a.identified[0].person;
        expect(hits[0].a.people.map((p) => p.id)).toContain(person.id);
        expect(c.what).toContain(person.name.split(' ')[0]);
        checked++;
      }
      if (checked) break;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('identifies from who is in only when the person is among them', () => {
    const clue = startSearch().clues.find((c) => !c.about)!;
    const upper = ring.ties.find((t) => t.lower === ring.start)!.upper;
    const at = (t: number): WhoAnswer => ask(ring, { kind: 'who', plotId: plotOf(upper), t, held: [clue.id] });
    expect(at(when(upper, 'home')).identified).toEqual([{ clueId: clue.id, person: expect.objectContaining({ id: idOf(upper) }) }]);
    let away = 7 * 60;
    while (whereIs(city, pop, upper, away) === 'home') away += 60;
    expect(at(away).identified).toEqual([]);
    expect(at(away).homes.flatMap((h) => h.people.map((p) => p.id))).not.toContain(idOf(upper));
    // and a clue that is not held is never spoken of
    expect(ask(ring, { kind: 'who', plotId: plotOf(upper), t: when(upper, 'home'), held: [] }).identified).toEqual([]);
  });

  it('says when someone is usually in if nobody is', () => {
    let empty = 0;
    for (let p = 0; p < city.plots.length && empty < 5; p++) {
      const w = ask(ring, { kind: 'who', plotId: city.plots[p].id, t: 11 * 60, held: [] });
      for (const h of w.homes) {
        if (h.people.length) expect(h.usuallyIn).toEqual([]);
        else if (pop.homeStart[pop.homeKey[p] + h.dwelling + 1] > pop.homeStart[pop.homeKey[p] + h.dwelling]) { expect(h.usuallyIn.length).toBeGreaterThan(0); empty++; }
      }
    }
    expect(empty).toBeGreaterThanOrEqual(5);
    expect(plotIndex(city, pop, city.plots[0].id)).toBe(0);
  });

  it('wins only for the one in charge, with a confirmed clue for every link', () => {
    const above = new Map(ring.ties.map((t) => [t.lower, t.upper]));
    const up = [ring.start];
    while (above.has(up[up.length - 1])) up.push(above.get(up[up.length - 1])!);
    expect(up[3]).toBe(ring.boss);
    const chain = up.map(idOf);
    // the clue of each link, as found in the lower member's home
    const clues = up.slice(0, 3).map((i, k) => {
      const tie = ring.ties.findIndex((t) => t.lower === i && t.upper === up[k + 1]);
      return cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]).find((c) => c.tie === tie)!.id;
    });
    const verdict = (personId: string, c: string[], confirmedClues: string[]) => ask(ring, { kind: 'accuse', personId, chain: c, confirmedClues });
    expect(verdict(chain[3], chain, clues).won).toBe(true);
    const unproven = verdict(chain[3], chain, clues.slice(1));
    expect(unproven.won).toBe(false);
    expect(verdict(chain[3], chain.slice(1), clues).won).toBe(false);          // not from the contact
    expect(verdict(chain[3], chain.slice(0, 3), clues).won).toBe(false);       // not to the accused
    expect(verdict(chain[3], [chain[0], chain[3]], clues).won).toBe(false);    // a step that is no tie
    // a failed proof reads the same whoever is accused
    expect(verdict(chain[1], [chain[0], chain[1]], []).reason).toBe(unproven.reason);
    const short = verdict(chain[2], chain.slice(0, 3), clues);
    expect(short.won).toBe(false);
    expect(short.reason).not.toBe(unproven.reason);
    const s = newState(caseFile(city, pop, ring), SEED, SIZE);
    const lost = record(s, { kind: 'accuse', personId: chain[2], chain: chain.slice(0, 3), confirmedClues: clues }, short);
    expect(lost).toMatchObject({ t: s.t + 3 * 1440, over: null });
    expect(travel(s, plotOf(ring.boss), { x: 1, y: 2 }, 25)).toMatchObject({ t: s.t + 25, plotId: plotOf(ring.boss), at: { x: 1, y: 2 } });
  });
});
