import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/core/geom';
import { DENIAL_LINES, GONE_LINE, TAKEN_LINES } from '../../src/game/cluedata';
import { byCar, front as frontOf, keeperOf, ringCars } from '../../src/game/cars';
import { carSpokenOf, cluesAt, lieTarget, talk, tieOfClue } from '../../src/game/evidence';
import { skippedTown, type Reaction } from '../../src/game/react';
import { caseFile, play } from '../../src/game/play';
import type { Act, AnswerOf, GameAction, SearchAnswer, StaffAnswer, Verdict, WhoAnswer } from '../../src/game/protocol';
import { buildRing } from '../../src/game/ring';
import { usuallyIn, whereIs } from '../../src/game/routine';
import { advance, canAct, chainTo, load, newState, provenTies, record, save, travel, waitUntilMorning, type CaseState } from '../../src/game/state';
import { spotsOf, standsAt, visitsNear } from '../../src/game/traffic';
import type { Ring } from '../../src/game/types';
import { generateCity } from '../../src/gen/city';
import { carsOn, carWords, plateOf } from '../../src/street/cars';
import { personIndex, plotIndex } from '../../src/people/query';
import { buildPopulation } from '../../src/people/population';
import { buildJourneyGraph, planJourney } from '../../src/transit/planner';
import { personId, personName } from '../../src/people/register';

type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;
/** A generated city with what playing it needs. */
function world(seed: number, size: number) {
  const city = generateCity(seed, { size });
  const pop = buildPopulation(city);
  return { seed, size, city, pop, graph: buildJourneyGraph(city) };
}
type World = ReturnType<typeof world>;
const MAIN = world(2, 3000);
const { city, pop, seed: SEED, size: SIZE } = MAIN;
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

/**
 * Plays a case as the page would: travelling to each place and knowing only the answers and the public register.
 * `force` puts the ring in a state whatever was done.
 */
function playThrough(w: World, ring: Ring, force?: Reaction): { s: CaseState; fractions: number; premised: number; gone: number; plates: number; waited: number } {
  const { city, pop, graph } = w;
  const idOf = (i: number): string => personId(city, pop, i);
  const plotOf = (i: number): string => city.plots[pop.plot[i]].id;
  /** The middle of a plot's frontage. */
  const front = (plotId: string): Vec2 => {
    const [a, b] = city.plots[plotIndex(city, pop, plotId)].footprint;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  let s = newState(caseFile(city, pop, ring), w.seed, w.size), fractions = 0, premised = 0, gone = 0, plates = 0, waited = 0;
  type Body = DistributiveOmit<Exclude<GameAction, { kind: 'newCase' }>, 'acts' | 't'>;
  const act = <B extends Body>(body: B): AnswerOf<Extract<GameAction, { kind: B['kind'] }>> => {
    type A = Extract<GameAction, { kind: B['kind'] }> & Exclude<GameAction, { kind: 'newCase' }>;
    if (!canAct(s).ok) s = waitUntilMorning(s);
    const a = { ...body, t: s.t, acts: s.acts } as unknown as A;
    const answer = play(city, pop, ring, a, force) as AnswerOf<A>;
    s = record(s, a, answer);
    return answer as AnswerOf<Extract<GameAction, { kind: B['kind'] }>>;
  };
  const go = (plotId: string): void => {
    if (s.plotId === plotId) return;
    if (!canAct(s).ok) s = waitUntilMorning(s);
    const to = front(plotId), j = planJourney(graph, s.at ?? front(s.plotId), to)!;
    if (!Number.isInteger(j.minutes)) fractions++;
    s = travel(s, plotId, to, j.minutes);
  };
  const held = (): string[] => Object.keys(s.clues);
  /** Wait at a plot, asking each hour who is in, until `done`. */
  const watch = (plotId: string, done: (w: WhoAnswer) => boolean): void => {
    go(plotId);
    for (let hours = 0; hours < 14 * 24; hours++, s = advance(s, 60)) {
      if (!canAct(s).ok) s = waitUntilMorning(s);
      if (done(act({ kind: 'who', plotId, held: held() }))) return;
    }
    throw new Error(`nothing seen at ${plotId}`);
  };
  /**
   * Talk to someone, wherever they can be found: at work on weekdays from nine to five if the register gives them a
   * job there, else at home.
   */
  const confront = (id: string): void => {
    const i = personIndex(city, pop, id), dwelling = pop.dwelling[i];
    const job = usuallyIn(pop, i, 'work') === 'never' ? null : city.businesses[pop.work[i]];
    for (let hours = 0; hours < 14 * 24; hours++, s = advance(s, 60)) {
      if (!canAct(s).ok) s = waitUntilMorning(s);
      const m = s.t % 1440;
      const atWork = job !== null && Math.floor(s.t / 1440) % 7 < 5 && m >= 9 * 60 && m < 17 * 60;
      const plotId = atWork ? job.plotId : plotOf(i);
      go(plotId);
      const w = act({ kind: 'who', plotId, held: held() });
      const theirs = atWork ? w.works.find((x) => x.businessId === job.id)! : w.homes.find((h) => h.dwelling === dwelling)!;
      if (theirs.people.some((p) => p.id === id)) { act({ kind: 'talk', personId: id, held: held() }); return; }
      if (skippedTown(ring, s.t, force?.since ?? null) === i && theirs.usuallyIn.includes(GONE_LINE)) gone++;
    }
    throw new Error(`never found ${id}`);
  };
  const searched = new Set<string>(), premises = new Set<string>();
  /** Homes where something has been taken away. */
  const emptied = new Set<string>();
  for (let round = 0; round < 8 && !chainTo(s, idOf(ring.boss)); round++) {
    for (const id of Object.keys(s.people)) {
      if (chainTo(s, idOf(ring.boss))) break;
      const i = personIndex(city, pop, id), home = `${plotOf(i)}|${pop.dwelling[i]}`;
      if (!searched.has(home)) {
        searched.add(home);
        go(plotOf(i));
        const view = found(act({ kind: 'search', plotId: plotOf(i), dwelling: pop.dwelling[i], identified: Object.keys(s.people) }));
        if (view.things.some((t) => TAKEN_LINES.includes(t.what))) emptied.add(home);
      }
      // something was taken: look where this person works
      if (emptied.has(home) && pop.work[i] >= 0) {
        const b = city.businesses[pop.work[i]];
        if (premises.has(b.id)) continue;
        premises.add(b.id);
        go(b.plotId);
        premised += found(act({ kind: 'premises', businessId: b.id, identified: Object.keys(s.people) })).clues.length;
      }
    }
    for (const c of Object.values(s.clues)) {
      if (c.about || c.target) continue;
      if (c.firm) {
        for (const b of city.businesses.filter((x) => x.name === c.firm)) {
          if (s.clues[c.id].target) break;
          go(b.plotId);
          act({ kind: 'staff', businessId: b.id, held: held() });
        }
      } else if (c.car) {
        // walk the street for the car described, as street view shows it at the time; if it is out, try each hour
        const { words, ends, other } = c.car;
        let seen: string[] = [], plotId = c.car.plotId;
        for (let hours = 0; hours < 14 * 24 && !seen.length; hours++) {
          if (hours) s = advance(s, 60);
          if (!canAct(s).ok) s = waitUntilMorning(s);
          const m = s.t % 1440, place = other && (Math.floor(s.t / 1440) % 7 > 4 || m < 9 * 60 || m >= 17 * 60) ? other : c.car;
          plotId = place.plotId;
          go(plotId);
          const spaces = city.streets.filter((x) => x.name === place.street).flatMap((x) => carsOn(city, x)).filter((k) => byCar(city, pop, k, plotId).near).map((k) => k.id);
          seen = act({ kind: 'cars', spaces }).flatMap((k) => (k && carWords(k) === words && plateOf(city, k.id).endsWith(ends) ? [k.id] : []));
          if (!seen.length) waited++;
        }
        expect(seen.length, c.what).toBe(1);
        act({ kind: 'plate', carId: seen[0], plotId, held: held(), identified: Object.keys(s.people) });
        plates++;
      } else watch(c.address!.plotId, () => s.clues[c.id].target !== null);
      expect(s.clues[c.id].target, c.what).not.toBeNull();
    }
    for (const c of Object.values(s.clues)) {
      if (s.clues[c.id].confirmed) continue;
      confront(c.owner.id);
    }
    // the page reloads mid-case
    const again = load(save(s), w.seed, w.size);
    expect(again).toEqual(s);
    s = again!;
  }
  return { s, fractions, premised, gone, plates, waited };
}

/** Accuse with what has been proven; the case as it stands after. */
function accuseBoss(w: World, ring: Ring, s: CaseState, force?: Reaction): CaseState {
  const boss = personId(w.city, w.pop, ring.boss), chain = chainTo(s, boss)!;
  const a = { kind: 'accuse', personId: boss, chain, confirmedClues: Object.values(s.clues).filter((c) => c.confirmed).map((c) => c.id), acts: s.acts } as const;
  if (!canAct(s).ok) s = waitUntilMorning(s);
  return record(s, a, play(w.city, w.pop, ring, a, force) as Verdict);
}

describe('a case played through the worker answers', () => {
  for (const caseSeed of [0, 1, 2]) {
    it(`case ${caseSeed} can be won in time`, () => {
      const ring = buildRing(city, pop, caseSeed);
      let { s, fractions } = playThrough(MAIN, ring);
      expect(fractions).toBeGreaterThan(0);
      const boss = idOf(ring.boss);
      const chain = chainTo(s, boss)!;
      expect(chain.length).toBe(4);
      expect(chain[0]).toBe(idOf(ring.start));
      s = accuseBoss(MAIN, ring, s);
      expect(s.over).toBe('won');
      expect(s.t).toBeLessThan(s.file.endsAt);
      // every proven tie is a real one
      for (const t of provenTies(s)) {
        const x = personIndex(city, pop, t.a), y = personIndex(city, pop, t.b);
        expect(ring.ties.some((r) => (r.lower === x && r.upper === y) || (r.lower === y && r.upper === x))).toBe(true);
      }
    }, 60_000);
  }
});

/** Step 3 and the clues moved from day 1, someone leaving on day `leaves`. */
const maxed = (leaves: number): Reaction => ({ step: 3, since: (leaves - 1) * 1440 + 7 * 60, movedAt: 7 * 60, kept: new Set() });

describe('the ring at its most alarmed from day 1', () => {
  const worlds: [string, World][] = [['2/3000', MAIN], ['4/4000', world(4, 4000)]];
  // The days these runs take are a lower bound on a player's: the scripted one stops as soon as it has a chain to
  // `ring.boss`, which no player is told.
  let met = 0;
  // someone leaves at once, or at the last morning that lets them
  for (const [name, w] of worlds) {
    for (const leaves of [1, 5]) {
      it(`seed ${name}: ten cases can each be won in time, someone leaving on day ${leaves}`, () => {
        const force = maxed(leaves);
        let premised = 0, gone = 0, plates = 0;
        for (let caseSeed = 0; caseSeed < 10; caseSeed++) {
          const ring = buildRing(w.city, w.pop, caseSeed);
          const r = playThrough(w, ring, force);
          expect(chainTo(r.s, personId(w.city, w.pop, ring.boss)), `case ${caseSeed}`).not.toBeNull();
          const s = accuseBoss(w, ring, r.s, force);
          expect(s.over, `case ${caseSeed}`).toBe('won');
          expect(s.t, `case ${caseSeed}`).toBeLessThan(s.file.endsAt);
          premised += r.premised;
          gone += r.gone;
          plates += r.plates;
        }
        expect(premised).toBeGreaterThan(0);
        expect(plates).toBeGreaterThan(0);
        met += gone;
      }, 120_000);
    }
  }
  it('has had at least one run call on a member who was out of town', () => {
    expect(met).toBeGreaterThan(0);
  });
});

describe('cases that only a talk at work wins at the ring\'s most alarmed', () => {
  const cases: [number, number, number, number][] = [[7, 3000, 21, 1], [7, 3000, 21, 5], [2, 3000, 38, 5]];
  for (const [seed, size, caseSeed, leaves] of cases) {
    it(`seed ${seed}/${size} case ${caseSeed}, someone leaving on day ${leaves}`, () => {
      const w = seed === 2 ? MAIN : world(seed, size);
      const force = maxed(leaves), ring = buildRing(w.city, w.pop, caseSeed);
      const s = accuseBoss(w, ring, playThrough(w, ring, force).s, force);
      expect(s.over).toBe('won');
      expect(s.t).toBeLessThan(s.file.endsAt);
    }, 120_000);
  }
});

describe('the case file', () => {
  it('gives the player until day 10 at 23:00', () => {
    expect(caseFile(city, pop, buildRing(city, pop, 0))).toMatchObject({ startsAt: 9 * 60, endsAt: 9 * 1440 + 23 * 60 });
  });
});

describe('the answers', () => {
  const NOW = { t: 9 * 60, acts: [] };
  const ring = buildRing(city, pop, 0);
  const home = (i: number) => ({ plotId: plotOf(i), dwelling: pop.dwelling[i] });
  const startSearch = () => found(ask(ring, { kind: 'search', ...home(ring.start), identified: [], ...NOW }));

  it('refuses a search without cause, at no cost', () => {
    const boss = ask(ring, { kind: 'search', ...home(ring.boss), identified: [], ...NOW });
    expect(boss).toEqual({ refused: expect.any(String), mood: expect.any(String) });
    const s = newState(caseFile(city, pop, ring), SEED, SIZE);
    expect(record(s, { kind: 'search', ...home(ring.boss), identified: [], ...NOW }, boss)).toBe(s);
    expect(ask(ring, { kind: 'search', plotId: 'nowhere', dwelling: 0, identified: [], ...NOW })).toEqual({ refused: expect.any(String), mood: expect.any(String) });
  });

  it('puts every clue of the home among its things, owned by one who lives there', () => {
    for (const i of ring.members) {
      const view = found(ask(ring, { kind: 'search', ...home(i), identified: [idOf(i)], ...NOW }));
      const planted = cluesAt(city, pop, ring, pop.plot[i], pop.dwelling[i]);
      expect(view.things.filter((t) => t.clue).map((t) => t.clue).sort()).toEqual(planted.map((c) => c.id).sort());
      for (const c of view.clues) {
        const thing = view.things.find((t) => t.clue === c.id)!;
        expect(thing.what).toBe(c.what);
        expect(view.people.find((p) => p.index === thing.owner)!.id).toBe(c.owner.id);
        expect(view.rooms.some((r) => r.id === thing.room)).toBe(true);
        // a partial clue gives no more than its words do
        if (!c.about) expect(c.what).toContain(c.firm ?? c.address?.label ?? c.car!.words);
      }
    }
  });

  it('identifies a firm clue from that staff list alone', () => {
    let checked = 0;
    for (const i of ring.members) {
      for (const c of found(ask(ring, { kind: 'search', ...home(i), identified: [idOf(i)], ...NOW })).clues) {
        if (!c.firm) continue;
        const held = [c.id];
        const lists = city.businesses.map((b) => ({ b, a: ask(ring, { kind: 'staff', businessId: b.id, held, ...NOW }) as StaffAnswer }));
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

  /** The first partial clue of a kind over some cases, with the person it means. */
  const partial = (kind: 'firm' | 'address') => {
    for (let caseSeed = 0; caseSeed < 20; caseSeed++) {
      const r = buildRing(city, pop, caseSeed);
      for (const i of r.members) {
        const clue = found(ask(r, { kind: 'search', ...home(i), identified: [idOf(i)], ...NOW })).clues.find((c) => c[kind] && tieOfClue(r, c.id) >= 0);
        if (clue) return { r, clue, upper: r.ties[tieOfClue(r, clue.id)].upper };
      }
    }
    throw new Error(`no ${kind} clue`);
  };
  const whoAt = (r: Ring, plotId: string, t: number, clueId: string): WhoAnswer => ask(r, { kind: 'who', plotId, t, held: [clueId], acts: [] });
  const inHome = (w: WhoAnswer): string[] => w.homes.flatMap((h) => h.people.map((p) => p.id));

  it('does not resolve a firm clue from seeing the person at home', () => {
    const { r, clue, upper } = partial('firm');
    const at = whoAt(r, plotOf(upper), when(upper, 'home'), clue.id);
    expect(inHome(at)).toContain(idOf(upper));
    expect(at.identified).toEqual([]);
    const work = city.businesses[pop.work[upper]];
    expect(whoAt(r, work.plotId, when(upper, 'work'), clue.id).identified).toEqual([{ clueId: clue.id, person: expect.objectContaining({ id: idOf(upper) }) }]);
  });

  it('resolves an address clue only from who is in at that home', () => {
    const { r, clue, upper } = partial('address');
    const at = (t: number): WhoAnswer => whoAt(r, clue.address!.plotId, t, clue.id);
    expect(at(when(upper, 'home')).identified).toEqual([{ clueId: clue.id, person: expect.objectContaining({ id: idOf(upper) }) }]);
    for (const b of city.businesses) expect((ask(r, { kind: 'staff', businessId: b.id, held: [clue.id], ...NOW }) as StaffAnswer).identified).toEqual([]);
    if (pop.work[upper] >= 0) expect(whoAt(r, city.businesses[pop.work[upper]].plotId, when(upper, 'work'), clue.id).identified).toEqual([]);
    let away = 7 * 60;
    while (whereIs(city, pop, upper, away) === 'home') away += 60;
    expect(at(away).identified).toEqual([]);
    expect(inHome(at(away))).not.toContain(idOf(upper));
    // and a clue that is not held is never spoken of
    expect(ask(r, { kind: 'who', plotId: clue.address!.plotId, t: when(upper, 'home'), held: [], acts: [] }).identified).toEqual([]);
  });

  it('settles a car clue from that car alone, checked from near it', () => {
    for (let caseSeed = 0; caseSeed < 20; caseSeed++) {
      const r = buildRing(city, pop, caseSeed);
      for (const i of r.members) {
        const clue = found(ask(r, { kind: 'search', ...home(i), identified: [idOf(i)], ...NOW })).clues.find((c) => c.car && tieOfClue(r, c.id) >= 0);
        if (!clue) continue;
        const upper = r.ties[tieOfClue(r, clue.id)].upper, spot = spotsOf(city, pop, r, upper).find((x) => x.when === clue.car!.when)!;
        const t = when(upper, spot.when === 'weekdays' ? 'work' : 'home');
        const check = (carId: string, plotId: string, held: string[], acts: Act[] = [], at = t) => ask(r, { kind: 'plate', carId, plotId, held, identified: [], t: at, acts });
        const right = check(spot.car.id, clue.car!.plotId, [clue.id]);
        expect(right).toMatchObject({ words: clue.car!.words, plate: spot.car.plate, learned: true, keeper: { id: idOf(upper) }, identified: [{ clueId: clue.id, person: { id: idOf(upper) } }] });
        // without the clue it is a car like any other
        expect(check(spot.car.id, clue.car!.plotId, [])).toMatchObject({ learned: false, identified: [], keeper: { id: idOf(upper) } });
        const others = carsOn(city, city.streets.find((x) => x.id === spot.space.streetId)!).filter((k) => k.id !== spot.car.id && byCar(city, pop, k, clue.car!.plotId).near);
        expect(others.length).toBeGreaterThan(0);
        for (const k of others) {
          const a = check(k.id, clue.car!.plotId, [clue.id]);
          if (!('refused' in a)) expect(a).toMatchObject({ learned: false, identified: [] });
          if (!('refused' in a) && a.keeper) expect(r.level.has(keeperOf(city, pop, r, k)!)).toBe([...ringCars(city, pop, r)].some(([m, x]) => x.car.id === k.id && r.level.has(m)));
        }
        const far = city.plots.find((p) => !byCar(city, pop, spot.space, p.id).near)!;
        const refused = check(spot.car.id, far.id, [clue.id]);
        expect(refused).toHaveProperty('refused');
        // nor when it is not there
        let out = t;
        while (whereIs(city, pop, upper, out) !== 'out') out += 60;
        expect(check(spot.car.id, clue.car!.plotId, [clue.id], [], out)).toMatchObject({ refused: 'That car has gone.' });
        // the time it takes, and what goes in the notebook
        const s0 = record(newState(caseFile(city, pop, r), SEED, SIZE), { kind: 'plate', carId: spot.car.id, plotId: far.id, held: [], identified: [], t: 540, acts: [] }, refused);
        expect(s0.acts).toEqual([]);
        const s1 = record(s0, { kind: 'plate', carId: spot.car.id, plotId: clue.car!.plotId, held: [], identified: [], t: 540, acts: [] }, right);
        expect(s1.t - s0.t).toBe(20);
        expect(s1.people[idOf(upper)].how).toBe('plate');
        expect(s1.cars).toEqual({ [idOf(upper)]: { words: spot.car.words, plate: spot.car.plate } });
        expect(record(s0, { kind: 'plate', carId: 'x', plotId: 'y', held: [], identified: [], t: 540, acts: [] }, { ...right, learned: false, identified: [] } as typeof right).cars).toEqual({});
        expect(load(save(s1), SEED, SIZE)).toEqual(s1);
        return;
      }
    }
    throw new Error('no car clue');
  });

  it('learns whose car a witness spoke of, once they have spoken', () => {
    let heard = 0;
    for (let caseSeed = 0; caseSeed < 6; caseSeed++) {
      const r = buildRing(city, pop, caseSeed), cars = new Map([...ringCars(city, pop, r)].map(([i, x]) => [x.car.id, { i, x }]));
      for (let i = 0; i < pop.count && heard < 8; i += 3) {
        const said = talk(city, pop, r, i, []);
        if (!said.car || !cars.has(said.car)) continue; // or a weekly caller nobody knows
        if (/ (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day evening/.test(said.text)) continue;
        heard++;
        const { i: whose } = cars.get(said.car)!, x = spotsOf(city, pop, r, whose).find((y) => said.text.includes(y.street) && said.text.includes(y.when))!;
        const t = when(whose, x.when === 'weekdays' ? 'work' : 'home');
        expect(said.names).toBeUndefined();
        expect(said.text).toContain(x.car.words);
        const acts: Act[] = [{ t: 540, kind: 'talk', target: idOf(i) }];
        expect(carSpokenOf(city, pop, r, said.car, acts)).toBe(true);
        expect(ask(r, { kind: 'plate', carId: said.car, plotId: x.plotId, held: [], identified: [], t, acts })).toMatchObject({ learned: true, keeper: { id: idOf(whose) } });
        expect(ask(r, { kind: 'plate', carId: said.car, plotId: x.plotId, held: [], identified: [], t, acts: [] })).toMatchObject({ learned: false });
        const a = ask(r, { kind: 'talk', personId: idOf(i), held: [], t: 540, acts: [] });
        expect(a.car).toEqual({ words: x.car.words, ends: x.ends, street: x.street, near: x.near, plotId: x.plotId, when: expect.stringContaining(x.when) });
        expect(Object.keys(a).sort()).toEqual(['car', 'confirms', 'from', 'mood', 'names', 'text']);
      }
    }
    expect(heard).toBeGreaterThan(3);
  });

  it('takes down whoever is parked near the home of someone known of an evening, suspect or not', () => {
    let suspects = 0, others = 0;
    for (let caseSeed = 0; caseSeed < 12; caseSeed++) {
      const r = buildRing(city, pop, caseSeed);
      for (const host of r.members) for (const v of visitsNear(city, pop, r, frontOf(city.plots[pop.plot[host]]), 100, 0)) {
        const t = v.dow * 1440 + 20 * 60;
        if (v.by === host || standsAt(city, pop, r, v.car, t)?.id !== v.space.id) continue;
        const check = (identified: string[], at = t) => ask(r, { kind: 'plate', carId: v.car.id, plotId: byCar(city, pop, v.space, plotOf(host)).by!, held: [], identified, t: at, acts: [] });
        const a = check([idOf(host)]);
        expect(a).toMatchObject({ learned: false, identified: [], keeper: { id: idOf(v.by) }, calling: { id: idOf(host) } });
        expect(check([])).toMatchObject({ calling: null });
        expect(check([idOf(v.by)])).toMatchObject({ calling: null });
        const s = record(newState(caseFile(city, pop, r), SEED, SIZE), { kind: 'plate', carId: v.car.id, plotId: 'x', held: [], identified: [], t, acts: [] }, a);
        if (v.by !== r.start) expect(s.people[idOf(v.by)]).toMatchObject({ how: 'calling', near: personName(pop, host) });
        expect(s.cars[idOf(v.by)].plate).toBe(v.car.plate);
        expect(provenTies(s)).toEqual([]);
        expect(load(save(s), SEED, SIZE)).toEqual(s);
        if (r.level.has(v.by)) suspects++; else others++;
      }
    }
    expect(suspects).toBeGreaterThan(10);
    expect(others).toBeGreaterThan(suspects);
  }, 60_000);

  it('says when someone is usually in if nobody is', () => {
    let empty = 0;
    for (let p = 0; p < city.plots.length && empty < 5; p++) {
      const w = ask(ring, { kind: 'who', plotId: city.plots[p].id, t: 11 * 60, held: [], acts: [] });
      for (const h of w.homes) {
        if (h.people.length) expect(h.usuallyIn).toEqual([]);
        else if (pop.homeStart[pop.homeKey[p] + h.dwelling + 1] > pop.homeStart[pop.homeKey[p] + h.dwelling]) { expect(h.usuallyIn.length).toBeGreaterThan(0); empty++; }
      }
    }
    expect(empty).toBeGreaterThanOrEqual(5);
    expect(plotIndex(city, pop, city.plots[0].id)).toBe(0);
  });

  const at = (step: 0 | 3): Reaction => ({ step, since: null, movedAt: null, kept: new Set() });
  type Talk = Extract<GameAction, { kind: 'talk' }>;
  /** Talk to member m holding the clues of their home, and the case as it stands after. */
  const confrontWith = (r: Ring, m: number, force?: Reaction) => {
    const clues = found(ask(r, { kind: 'search', ...home(m), identified: [idOf(m)], ...NOW })).clues.filter((c) => c.owner.id === idOf(m));
    let s = newState(caseFile(city, pop, r), SEED, SIZE);
    for (const c of clues) s = { ...s, clues: { ...s.clues, [c.id]: { ...c, target: null, confirmed: false } } };
    const action: Talk = { kind: 'talk', personId: idOf(m), held: clues.map((c) => c.id), t: s.t, acts: s.acts };
    const answer = play(city, pop, r, action, force) as AnswerOf<Talk>;
    return { s, action, answer, after: record(s, action, answer) };
  };
  const denies = (text: string): boolean => DENIAL_LINES.some((l) => text.startsWith(l.split('{')[0]));
  const callOn = (r: Ring, j: number, held: string[], t: number, acts: Act[], force?: Reaction): AnswerOf<Talk> =>
    play(city, pop, r, { kind: 'talk', personId: idOf(j), held, t, acts } satisfies Talk, force) as AnswerOf<Talk>;

  it('takes a lie down as hearsay that proves nothing', () => {
    let lied = 0, calmer = 0;
    for (const m of ring.members) {
      const { action, answer, after } = confrontWith(ring, m, at(3));
      const calm = confrontWith(ring, m, at(0));
      if (!answer.names) continue;
      lied++;
      const j = lieTarget(city, pop, ring, m)!;
      expect(answer.names.id).toBe(idOf(j));
      // all but the decoy in the boss's home, which proves nothing
      expect(action.held.filter((c) => tieOfClue(ring, c) < 0).length).toBe(m === ring.boss ? 1 : 0);
      expect(answer.confirms.slice().sort()).toEqual(action.held.filter((c) => tieOfClue(ring, c) >= 0).sort());
      expect(after.people[idOf(j)]).toMatchObject({ how: 'testimony' });
      expect(provenTies(after).some((t) => t.a === idOf(j) || t.b === idOf(j))).toBe(false);
      expect(chainTo(after, idOf(j))).toBeNull();
      const denial = callOn(ring, j, action.held, after.t, after.acts, at(3));
      expect(denies(denial.text)).toBe(true);
      expect(denial.names).toBeNull();
      expect(denial.confirms).toEqual([]);
      // nothing to deny before the member has been talked to
      expect(denies(callOn(ring, j, action.held, after.t, [], at(3)).text)).toBe(false);
      if (!calm.answer.names) {
        calmer++;
        expect(denies(callOn(ring, j, action.held, calm.after.t, calm.after.acts, at(0)).text)).toBe(false);
      }
    }
    expect(lied).toBeGreaterThan(0);
    // the step the history gives is the one the member lies at
    expect(calmer).toBeGreaterThan(0);
  });

  it('denies a lie told in the history the page saved', () => {
    for (let caseSeed = 0; caseSeed < 20; caseSeed++) {
      const r = buildRing(city, pop, caseSeed);
      for (const m of r.members) {
        const { action, answer, after } = confrontWith(r, m);
        if (!answer.names) continue;
        const j = lieTarget(city, pop, r, m)!;
        expect(denies(callOn(r, j, action.held, after.t, after.acts).text)).toBe(true);
        expect(denies(callOn(r, j, action.held, after.t, action.acts).text)).toBe(false);
        return;
      }
    }
    throw new Error('nobody lied on a quiet day');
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
    const verdict = (personId: string, c: string[], confirmedClues: string[]) => ask(ring, { kind: 'accuse', personId, chain: c, confirmedClues, acts: [] });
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
    const lost = record(s, { kind: 'accuse', personId: chain[2], chain: chain.slice(0, 3), confirmedClues: clues, acts: [] }, short);
    expect(lost).toMatchObject({ t: s.t + 3 * 1440, over: null });
    expect(travel(s, plotOf(ring.boss), { x: 1, y: 2 }, 25)).toMatchObject({ t: s.t + 25, plotId: plotOf(ring.boss), at: { x: 1, y: 2 } });
  });
});
