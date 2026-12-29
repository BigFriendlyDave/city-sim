import { describe, expect, it } from 'vitest';
import type { CaseFile, ClueNote, Named } from '../../src/game/protocol';
import { advance, canAct, chainTo, carsToFind, load, newState, provenTies, record, save, travel, waitUntilEvening, waitUntilMorning, type CaseState } from '../../src/game/state';

const DAY = 1440, END = 9 * DAY + 23 * 60;
const who = (id: string): Named => ({ id, name: `Name ${id}`, plotId: `plot ${id}` });
const file: CaseFile = { caseSeed: 3, start: { ...who('a'), label: '1 High Street' }, startsAt: 540, endsAt: END };
const start = (): CaseState => newState(file, 7, 4000);
const note = (id: string, owner: string, about: string | null): ClueNote =>
  ({ id, what: `clue ${id}`, owner: who(owner), about: about === null ? null : who(about), firm: about === null ? 'Firm' : null, address: null, car: null });
const searched = (s: CaseState, ...clues: ClueNote[]): CaseState =>
  record(s, { kind: 'search', plotId: 'p', dwelling: 0, identified: [], t: s.t, acts: s.acts }, { clues } as never);
const talked = (s: CaseState, from: string, confirms: string[], names: string | null = null): CaseState =>
  record(s, { kind: 'talk', personId: from, held: [], t: s.t, acts: s.acts }, { from: who(from), text: 'Aye.', car: null, mood: '', confirms, names: names === null ? null : who(names) });
const staff = (s: CaseState, clueId: string, person: string): CaseState =>
  record(s, { kind: 'staff', businessId: 'b', held: [], t: s.t, acts: s.acts }, { total: 1, people: [], mood: '', identified: [{ clueId, person: who(person) }] });

describe('the clock', () => {
  it('starts on day 1 at 09:00 with the case-file person in the notebook', () => {
    expect(start()).toMatchObject({ t: 540, plotId: 'plot a', at: null, over: null, people: { a: { how: 'case' } } });
  });

  it('loses the case at day 10 23:00, after which nothing is done', () => {
    const before = advance(start(), END - 540 - 1);
    expect(before.over).toBeNull();
    const out = advance(before, 1);
    expect(out.over).toBe('lost');
    expect(canAct(out)).toEqual({ ok: false, reason: expect.stringContaining('out of time') });
    expect(talked(out, 'a', [])).toBe(out);
    expect(travel(out, 'q', { x: 0, y: 0 }, 10)).toBe(out);
    expect(waitUntilMorning(out)).toBe(out);
  });

  it('refuses the night, and waits for 07:00', () => {
    const at = (t: number): CaseState => ({ ...start(), t });
    for (const t of [23 * 60, DAY, DAY + 7 * 60 - 1]) {
      expect(canAct(at(t))).toEqual({ ok: false, reason: 'Wait until morning' });
      expect(waitUntilMorning(at(t)).t).toBe(DAY + 7 * 60);
      expect(talked(at(t), 'a', [])).toEqual(at(t));
    }
    expect(canAct(at(23 * 60 - 1)).ok).toBe(true);
    expect(canAct(at(DAY + 7 * 60)).ok).toBe(true);
    expect(waitUntilMorning(at(540)).t).toBe(DAY + 7 * 60);
    expect(waitUntilMorning(at(END - 60)).over).toBe('lost');
  });

  it('waits until 18:00 the same day, and only before then', () => {
    const at = (t: number): CaseState => ({ ...start(), t });
    expect(waitUntilEvening(at(540)).t).toBe(18 * 60);
    expect(waitUntilEvening(at(DAY + 3 * 60)).t).toBe(DAY + 18 * 60); // in the night: that day's evening
    expect(waitUntilEvening(at(18 * 60 - 1)).t).toBe(18 * 60);
    for (const t of [18 * 60, 20 * 60, 23 * 60 + 30]) expect(waitUntilEvening(at(t))).toEqual(at(t));
    const over = { ...at(540), over: 'won' as const };
    expect(waitUntilEvening(over)).toBe(over);
  });

  it('counts a journey in whole minutes, so that the save still loads', () => {
    const s = travel(start(), 'plot b', { x: 1.25, y: 2.5 }, 10.5427);
    expect(s.t).toBe(540 + 11);
    expect(load(save(s), 7, 4000)).toEqual(s);
  });

  it('loses the case when a wrong accusation runs past the end', () => {
    const s = advance(start(), END - 540 - 2 * DAY - 60); // 22:00, two days short
    expect(s.over).toBeNull();
    expect(record(s, { kind: 'accuse', personId: 'a', chain: [], confirmedClues: [], acts: [] }, { won: false, reason: '' }).over).toBe('lost');
  });

  it('charges each action its time', () => {
    const s = start();
    expect(talked(s, 'a', []).t).toBe(540 + 20);
    expect(searched(s).t).toBe(540 + 60);
    expect(staff(s, 'none', 'z').t).toBe(540 + 30);
    expect(record(s, { kind: 'who', plotId: 'p', t: 540, held: [], acts: [] }, { homes: [], works: [], identified: [], mood: '' }).t).toBe(540);
    expect(record(s, { kind: 'accuse', personId: 'a', chain: [], confirmedClues: [], acts: [] }, { won: false, reason: '' }).t).toBe(540 + 3 * DAY);
  });
});

describe('the notebook', () => {
  it('proves a tie only when its clue is confirmed and both ends are identified', () => {
    // a partial clue confirmed before its person is known
    let s = talked(searched(start(), note('c1', 'a', null)), 'a', ['c1']);
    expect(provenTies(s)).toEqual([]);
    expect(Object.keys(s.people)).toEqual(['a']);
    s = staff(s, 'c1', 'b');
    expect(s.people.b.how).toBe('records');
    expect(provenTies(s)).toEqual([{ a: 'a', b: 'b', clue: 'c1' }]);
    // identified, but not yet confirmed
    s = searched(s, note('c2', 'b', null), note('d1', 'b', 'a'));
    s = staff(s, 'c2', 'c');
    expect(provenTies(s).length).toBe(1);
    // the other clue of a tie already proven adds nothing
    s = talked(s, 'b', ['d1', 'c2', 'unheld']);
    expect(provenTies(s).map((t) => [t.a, t.b])).toEqual([['a', 'b'], ['b', 'c']]);
    expect(chainTo(s, 'c')).toEqual(['a', 'b', 'c']);
    expect(chainTo(s, 'z')).toBeNull();
    // a second search keeps what was found out
    expect(searched(s, note('c1', 'a', null)).clues.c1).toMatchObject({ target: 'b', confirmed: true });
  });

  it('records whom people speak of and what they say', () => {
    const s = talked(start(), 'x', [], 'y');
    expect(s.people.y.how).toBe('testimony');
    expect(s.people.x).toBeUndefined(); // talking to someone gives no cause to search them
    expect(s.log).toEqual([{ t: 540, from: who('x'), text: 'Aye.', car: null }]);
  });
});

describe('the action history', () => {
  it('appends each talk, search and staff list, at the time it began', () => {
    expect(start()).toMatchObject({ v: 7, acts: [] });
    let s = talked(start(), 'x', []);
    s = record(s, { kind: 'search', plotId: 'p', dwelling: 2, identified: [], t: s.t, acts: s.acts }, { clues: [], mood: '' } as never);
    s = staff(s, 'none', 'z');
    expect(s.acts).toEqual([{ t: 540, kind: 'talk', target: 'x' }, { t: 560, kind: 'search', target: 'p|2' }, { t: 620, kind: 'staff', target: 'b' }]);
  });

  it('appends nothing for a refused search, a look, an accusation or an action at night', () => {
    const s = start();
    expect(record(s, { kind: 'search', plotId: 'p', dwelling: 0, identified: [], t: s.t, acts: [] }, { refused: 'no', mood: '' }).acts).toEqual([]);
    expect(record(s, { kind: 'who', plotId: 'p', t: 540, held: [], acts: [] }, { homes: [], works: [], identified: [], mood: '' }).acts).toEqual([]);
    expect(record(s, { kind: 'accuse', personId: 'a', chain: [], confirmedClues: [], acts: [] }, { won: false, reason: '' }).acts).toEqual([]);
    expect(talked({ ...s, t: DAY }, 'x', []).acts).toEqual([]);
  });

  it('saves and loads a long one, and refuses version 1, 2 and 3 saves', () => {
    let s = start();
    for (let k = 0; k < 300; k++) s = talked({ ...s, t: 540 }, `p${k}`, []);
    expect(s.acts.length).toBe(300);
    expect(load(save(s), 7, 4000)).toEqual(s);
    const { acts, ...old } = start();
    expect(acts).toEqual([]);
    expect(load(JSON.stringify({ ...old, v: 1 }), 7, 4000)).toBeNull();
    // saved against the people of a city before its stations had staff and hosts gave up a flat
    expect(load(JSON.stringify({ ...start(), v: 2 }), 7, 4000)).toBeNull();
    // its journey times are of a city whose cut-off stations had no second way out
    expect(load(JSON.stringify({ ...start(), v: 3 }), 7, 4000)).toBeNull();
  });
});

describe('saving', () => {
  const played = (): CaseState => {
    let s = travel(start(), 'plot b', { x: 10.5, y: -3 }, 17);
    s = talked(searched(s, note('c1', 'a', null), note('d1', 'a', 'e')), 'a', ['c1'], 'y');
    return staff(s, 'c1', 'b');
  };

  it('round-trips exactly', () => {
    for (const s of [start(), played(), { ...played(), over: 'won' as const }]) expect(load(save(s), 7, 4000)).toEqual(s);
  });

  it('rejects another city, another size and anything malformed', () => {
    const json = save(played());
    expect(load(json, 8, 4000)).toBeNull();
    expect(load(json, 7, 3000)).toBeNull();
    for (const bad of ['', 'nonsense', 'null', '[]', '{}', json.slice(0, -5)]) expect(load(bad, 7, 4000)).toBeNull();
    const s = played();
    const broken: unknown[] = [
      { ...s, v: 4 }, { ...s, v: 5 }, { ...s, v: 6 }, { ...s, t: '1' }, { ...s, at: {} }, { ...s, over: 'maybe' }, { ...s, file: { ...s.file, start: null } },
      { ...s, people: { a: { name: 'x' } } }, { ...s, clues: { other: s.clues.c1 } }, { ...s, clues: { c1: { ...s.clues.c1, owner: null } } },
      { ...s, log: {} }, { ...s, acts: undefined }, { ...s, acts: {} }, { ...s, acts: [{ t: 540, kind: 'accuse', target: 'a' }] },
      { ...s, acts: [{ t: '540', kind: 'talk', target: 'a' }] }, { ...s, acts: [{ t: 540, kind: 'talk' }] },
    ];
    for (const x of broken) expect(load(JSON.stringify(x), 7, 4000), JSON.stringify(x).slice(0, 80)).toBeNull();
  });
});

describe('where a clue was found', () => {
  it('marks a premises clue with the business, and no other', () => {
    const premises = record(start(), { kind: 'premises', businessId: 'b', identified: [], t: 540, acts: [] },
      { label: 'Somewhere Works', clues: [note('p1', 'a', 'b'), note('p2', 'a', 'c')] } as never);
    expect(premises.clues.p1.at).toBe('Somewhere Works');
    expect(premises.clues.p2.at).toBe('Somewhere Works');
    const home = searched(start(), note('h1', 'a', 'b'), note('h2', 'a', 'c'));
    expect('at' in home.clues.h1 || 'at' in home.clues.h2).toBe(false);
    expect(load(save(premises), 7, 4000)).toEqual(premises);
    expect(load(save({ ...premises, clues: { p1: { ...premises.clues.p1, at: 3 as never } } }), 7, 4000)).toBeNull();
  });
});

describe('a car a witness spoke of', () => {
  const at = { t: 600, from: { id: 'w', name: 'W W', plotId: 'p' } };
  const check = (text: string, learned = true): boolean => {
    const s = { ...start(), log: [{ ...at, text, car: null }] };
    const answer = { words: 'dark red van', plate: '1234 KX', keeper: { id: 'k', name: 'K K', plotId: 'q', label: 'x' }, learned, calling: null, identified: [], mood: '' };
    return 'k' in record(s, { kind: 'plate', carId: 'c', plotId: 'p', held: [], identified: [], t: 700, acts: [] }, answer).people;
  };
  it('puts its keeper in the notebook only if that was really said', () => {
    expect(check('Watch the dark red van on Some Street, by Other Road. Ends KX, the plate.')).toBe(true);
    expect(check('Yes, I know them. All right.')).toBe(false);
    expect(check('Watch the dark red van on Some Street, by Other Road. Ends KV, the plate.')).toBe(false);
    expect(check('Watch the dark red van on Some Street, by Other Road. Ends KX, the plate.', false)).toBe(false);
  });
});

describe('cars people have spoken of', () => {
  const car = { words: 'silver hatchback', ends: 'KX', street: 'Some Street', near: 'Other Road', plotId: 'p', when: 'Tuesday evenings' };
  const from = { id: 'w', name: 'W W', plotId: 'p' };
  const heard = (s: CaseState, c = car): CaseState => record(s, { kind: 'talk', personId: 'w', held: [], t: s.t, acts: s.acts }, { from, text: 'x', names: null, car: c, confirms: [], mood: '' });
  it('are to be found once each, until their keeper is known, and are saved', () => {
    const s = heard(heard(heard(start())), { ...car, ends: 'BD' });
    expect(carsToFind(s)).toEqual([{ car, from }, { car: { ...car, ends: 'BD' }, from }]);
    expect(load(save(s), 7, 4000)).toEqual(s);
    expect(load(save({ ...s, log: [{ ...s.log[0], car: { words: 'x' } as never }] }), 7, 4000)).toBeNull();
    const read = record(s, { kind: 'plate', carId: 'c', plotId: 'p', held: [], identified: [], t: s.t, acts: [] },
      { words: car.words, plate: '1234 KX', keeper: { id: 'k', name: 'K K', plotId: 'q', label: 'x' }, learned: false, calling: from, identified: [], mood: '' });
    expect(read.people.k).toEqual({ name: 'K K', plotId: 'q', how: 'calling', near: 'W W' });
    expect(carsToFind(read).map((x) => x.car.ends)).toEqual(['BD']);
  });
});
