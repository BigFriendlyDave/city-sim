import { describe, expect, it } from 'vitest';
import type { CaseFile, ClueNote, Named } from '../../src/game/protocol';
import { advance, canAct, chainTo, load, newState, provenTies, record, save, travel, waitUntilEvening, waitUntilMorning, type CaseState } from '../../src/game/state';

const DAY = 1440, END = 9 * DAY + 23 * 60;
const who = (id: string): Named => ({ id, name: `Name ${id}`, plotId: `plot ${id}` });
const file: CaseFile = { caseSeed: 3, start: { ...who('a'), label: '1 High Street' }, startsAt: 540, endsAt: END };
const start = (): CaseState => newState(file, 7, 4000);
const note = (id: string, owner: string, about: string | null): ClueNote =>
  ({ id, what: `clue ${id}`, owner: who(owner), about: about === null ? null : who(about), firm: about === null ? 'Firm' : null, address: null });
const searched = (s: CaseState, ...clues: ClueNote[]): CaseState =>
  record(s, { kind: 'search', plotId: 'p', dwelling: 0, identified: [] }, { clues } as never);
const talked = (s: CaseState, from: string, confirms: string[], names: string | null = null): CaseState =>
  record(s, { kind: 'talk', personId: from, held: [] }, { from: who(from), text: 'Aye.', confirms, names: names === null ? null : who(names) });
const staff = (s: CaseState, clueId: string, person: string): CaseState =>
  record(s, { kind: 'staff', businessId: 'b', held: [] }, { total: 1, people: [], identified: [{ clueId, person: who(person) }] });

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
    expect(record(s, { kind: 'accuse', personId: 'a', chain: [], confirmedClues: [] }, { won: false, reason: '' }).over).toBe('lost');
  });

  it('charges each action its time', () => {
    const s = start();
    expect(talked(s, 'a', []).t).toBe(540 + 20);
    expect(searched(s).t).toBe(540 + 60);
    expect(staff(s, 'none', 'z').t).toBe(540 + 30);
    expect(record(s, { kind: 'who', plotId: 'p', t: 540, held: [] }, { homes: [], works: [], identified: [] }).t).toBe(540);
    expect(record(s, { kind: 'accuse', personId: 'a', chain: [], confirmedClues: [] }, { won: false, reason: '' }).t).toBe(540 + 3 * DAY);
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
    expect(s.log).toEqual([{ t: 540, from: who('x'), text: 'Aye.' }]);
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
      { ...s, v: 2 }, { ...s, t: '1' }, { ...s, at: {} }, { ...s, over: 'maybe' }, { ...s, file: { ...s.file, start: null } },
      { ...s, people: { a: { name: 'x' } } }, { ...s, clues: { other: s.clues.c1 } }, { ...s, clues: { c1: { ...s.clues.c1, owner: null } } },
      { ...s, log: {} },
    ];
    for (const x of broken) expect(load(JSON.stringify(x), 7, 4000), JSON.stringify(x).slice(0, 80)).toBeNull();
  });
});
