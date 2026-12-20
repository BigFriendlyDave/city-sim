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
