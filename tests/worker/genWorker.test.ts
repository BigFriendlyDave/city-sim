import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The worker module talks to `self`; stub it, and make the planner graph and the generator controllable.
const state = { graphThrows: false, cityThrows: false };
vi.mock('../../src/transit/planner', () => ({
  buildJourneyGraph: () => { if (state.graphThrows) throw new Error('graph threw'); return {}; },
  planJourney: () => null,
}));
vi.mock('../../src/gen/city', async (orig) => {
  const real = await orig<typeof import('../../src/gen/city')>();
  return {
    ...real,
    generateCity: (seed: number, opts: any) => {
      if (state.cityThrows) throw new Error('city threw');
      const c = real.generateCity(seed, { size: opts.size });
      opts.onCity?.(c);
      return c;
    },
  };
});

const sent: any[] = [];
let scope: { onmessage: ((e: { data: any }) => void) | null };

beforeEach(async () => {
  vi.useFakeTimers();
  sent.length = 0;
  state.graphThrows = false; state.cityThrows = false;
  scope = { onmessage: null, postMessage: (m: any) => sent.push(m) } as any;
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('../../src/worker/genWorker');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const send = (data: any): void => scope.onmessage!({ data });
const types = (): string[] => sent.map((m) => m.type);

describe('genWorker people register', () => {
  it('is built and answers queries even when the planner graph fails', () => {
    state.graphThrows = true;
    send({ type: 'generate', seed: 2, size: 3000, jobId: 1 });
    send({ type: 'people', jobId: 1, reqId: 7, query: 'search', arg: 'mac' }); // before the register exists
    expect(types()).toContain('error');
    expect(types()).not.toContain('population');
    vi.runAllTimers();
    expect(types()).toContain('population');
    const a = sent.find((m) => m.type === 'peopleAnswer');
    expect(a).toMatchObject({ jobId: 1, reqId: 7 });
    expect(Array.isArray(a.answer)).toBe(true);
    send({ type: 'people', jobId: 1, reqId: 8, query: 'person', arg: 'nope.0.0' });
    expect(sent.find((m) => m.type === 'peopleAnswer' && m.reqId === 8).answer).toBeNull();
  }, 60_000);

  it('answers a home query, queued before the register, with the plan; a bad arg gets null', () => {
    send({ type: 'generate', seed: 2, size: 3000, jobId: 1 });
    const city = sent.find((m) => m.type === 'city').city;
    const plot = city.plots.find((p: any) => p.type === 'tenement' && p.dwellings > 1);
    send({ type: 'people', jobId: 1, reqId: 9, query: 'home', arg: `${plot.id}|1` });
    vi.runAllTimers();
    const a = sent.find((m) => m.type === 'peopleAnswer' && m.reqId === 9).answer;
    expect(a).toMatchObject({ plotId: plot.id, dwelling: 1, kind: 'flat' });
    expect(a.rooms.length).toBeGreaterThan(0);
    expect(typeof a.label).toBe('string');
    send({ type: 'people', jobId: 1, reqId: 10, query: 'home', arg: `${plot.id}|${plot.dwellings}` });
    send({ type: 'people', jobId: 1, reqId: 11, query: 'home', arg: 'nonsense' });
    expect(sent.find((m) => m.type === 'peopleAnswer' && m.reqId === 10).answer).toBeNull();
    expect(sent.find((m) => m.type === 'peopleAnswer' && m.reqId === 11).answer).toBeNull();
  }, 60_000);

  it('a failing city posts one error and no population', () => {
    state.cityThrows = true;
    send({ type: 'generate', seed: 2, size: 3000, jobId: 1 });
    vi.runAllTimers();
    expect(sent.filter((m) => m.type === 'error').length).toBe(1);
    expect(types()).not.toContain('population');
  });

  it('a register built for an older city is not installed against a newer one', () => {
    send({ type: 'generate', seed: 2, size: 3000, jobId: 1 });
    send({ type: 'generate', seed: 3, size: 3000, jobId: 2 });
    vi.runAllTimers();
    const pops = sent.filter((m) => m.type === 'population');
    expect(pops.map((m) => m.jobId)).toEqual([2]);
  }, 60_000);
});

describe('genWorker case', () => {
  const answer = (reqId: number): any => sent.find((m) => m.type === 'gameAnswer' && m.reqId === reqId)?.answer;
  const failure = (reqId: number): string | undefined => sent.find((m) => m.type === 'error' && m.reqId === reqId)?.message;
  const game = (jobId: number, reqId: number, action: any): void => send({ type: 'game', jobId, reqId, action });

  it('refuses actions before newCase, then answers every action; a new city drops the case', () => {
    send({ type: 'generate', seed: 2, size: 3000, jobId: 1 });
    game(1, 1, { kind: 'who', plotId: 'x', t: 600, held: [] }); // before the register exists
    game(1, 2, { kind: 'newCase', caseSeed: 0 });
    vi.runAllTimers();
    expect(failure(1)).toMatch(/no case/);
    const file = answer(2);
    expect(file).toMatchObject({ caseSeed: 0, startsAt: 540, endsAt: 9 * 1440 + 23 * 60 });
    const { id, plotId } = file.start;
    game(1, 3, { kind: 'who', plotId, t: 1440 + 20 * 60, held: [] });
    expect(answer(3).homes.length).toBeGreaterThan(0);
    game(1, 4, { kind: 'talk', personId: id, held: [] });
    expect(answer(4)).toMatchObject({ from: { id, plotId }, confirms: [] });
    const dwelling = Number(id.split('.').at(-2));
    game(1, 5, { kind: 'search', plotId, dwelling, identified: [id] });
    expect(answer(5).clues.length).toBeGreaterThan(0);
    const city = sent.find((m) => m.type === 'city').city;
    game(1, 6, { kind: 'staff', businessId: city.businesses[0].id, held: [] });
    expect(Array.isArray(answer(6).people)).toBe(true);
    game(1, 7, { kind: 'accuse', personId: id, chain: [id], confirmedClues: [] });
    expect(answer(7).won).toBe(false);
    // no answer says who is in the ring
    for (const n of [2, 3, 4, 5, 6, 7]) expect(JSON.stringify(answer(n))).not.toMatch(/"(level|tie|ties|members|boss|decoy)"/);

    send({ type: 'generate', seed: 3, size: 3000, jobId: 2 });
    vi.runAllTimers();
    game(2, 8, { kind: 'talk', personId: id, held: [] });
    expect(failure(8)).toMatch(/no case/);
  }, 60_000);
});

