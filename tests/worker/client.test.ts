import { describe, expect, it } from 'vitest';
import { CityClient, type WorkerLike } from '../../src/worker/client';

class FakeWorker implements WorkerLike {
  onmessage: ((e: { data: any }) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  terminated = false;
  posted: any[] = [];
  postMessage(m: any) { this.posted.push(m); }
  terminate() { this.terminated = true; }
  emit(data: any) { this.onmessage?.({ data }); }
}

describe('CityClient', () => {
  it('supersedes an in-flight job', async () => {
    const workers: FakeWorker[] = [];
    const client = new CityClient(() => { const w = new FakeWorker(); workers.push(w); return w; });
    const progress: number[] = [];
    const p1 = client.generate(1, 3000, () => progress.push(1));
    const r1 = p1.then(() => 'resolved', (e) => (e as Error).message);
    const p2 = client.generate(2, 3000, (_s, f) => progress.push(f));
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].terminated).toBe(false);
    expect(await r1).toBe('superseded');
    // late message from the dead worker is ignored
    workers[0].emit({ type: 'city', jobId: workers[0].posted[0].jobId, city: { seed: 1 } });
    const job2 = workers[1].posted[0];
    expect(job2).toMatchObject({ type: 'generate', seed: 2, size: 3000 });
    workers[1].emit({ type: 'progress', jobId: job2.jobId, stage: 'terrain', frac: 0.5 });
    workers[1].emit({ type: 'city', jobId: job2.jobId, city: { seed: 2 } });
    expect(((await p2) as any).seed).toBe(2);
    expect(progress).toEqual([0.5]);
    // the worker stays open for the transit network and plan requests
    expect(workers[1].terminated).toBe(false);
  });

  it('keeps the worker open after the city and passes on the transit network', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const got: any[] = [];
    const p = client.generate(1, 3000, () => {}, (t) => got.push(t));
    const id = w.posted[0].jobId;
    w.emit({ type: 'city', jobId: id, city: { seed: 1, transit: null } });
    await p;
    expect(w.terminated).toBe(false);
    w.emit({ type: 'transit', jobId: id, transit: { routes: [], stops: [], interchanges: [] } });
    expect(got).toEqual([{ routes: [], stops: [], interchanges: [] }]);
  });

  it('plan round-trips', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const p = client.generate(1, 3000);
    const id = w.posted[0].jobId;
    w.emit({ type: 'city', jobId: id, city: { seed: 1 } });
    await p;
    const j = client.plan({ x: 1, y: 2 }, { x: 3, y: 4 });
    const req = w.posted[1];
    expect(req).toMatchObject({ type: 'plan', jobId: id, from: { x: 1, y: 2 }, to: { x: 3, y: 4 } });
    // a reply to another request is not this one's
    w.emit({ type: 'journey', jobId: id, reqId: req.reqId + 1, journey: { legs: [], minutes: 99 } });
    w.emit({ type: 'journey', jobId: id, reqId: req.reqId, journey: { legs: [], minutes: 5 } });
    expect(await j).toEqual({ legs: [], minutes: 5 });
  });

  it('a new city supersedes pending plans', async () => {
    const workers: FakeWorker[] = [];
    const client = new CityClient(() => { const w = new FakeWorker(); workers.push(w); return w; });
    const p = client.generate(1, 3000);
    workers[0].emit({ type: 'city', jobId: workers[0].posted[0].jobId, city: { seed: 1 } });
    await p;
    const j = client.plan({ x: 0, y: 0 }, { x: 1, y: 1 }).then(() => 'resolved', (e) => (e as Error).message);
    client.generate(2, 3000);
    expect(workers[0].terminated).toBe(true);
    expect(await j).toBe('superseded');
  });

  it('plan without a city rejects', async () => {
    const client = new CityClient(() => new FakeWorker());
    await expect(client.plan({ x: 0, y: 0 }, { x: 1, y: 1 })).rejects.toThrow('no city');
  });

  it('rejects when the worker errors', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const p = client.generate(1, 3000, () => {});
    w.onerror?.({ message: 'boom' });
    await expect(p).rejects.toThrow('boom');
  });

  it('a failure after the city rejects plans with its message, and says so once', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const failed: string[] = [];
    const p = client.generate(1, 3000, () => {}, () => {}, (msg) => failed.push(msg));
    const id = w.posted[0].jobId;
    w.emit({ type: 'city', jobId: id, city: { seed: 1 } });
    await p;
    const j1 = client.plan({ x: 1, y: 2 }, { x: 3, y: 4 }).then(() => 'ok', (e) => (e as Error).message);
    // one plan fails on its own: only that one is rejected
    w.emit({ type: 'error', jobId: id, reqId: w.posted[1].reqId, message: 'bad point' });
    expect(await j1).toBe('bad point');
    expect(failed).toEqual([]);
    // the network fails: pending and later plans are rejected with the message
    const j2 = client.plan({ x: 1, y: 2 }, { x: 3, y: 4 }).then(() => 'ok', (e) => (e as Error).message);
    w.emit({ type: 'error', jobId: id, message: 'transit stage threw' });
    expect(await j2).toBe('timetables unavailable: transit stage threw');
    expect(failed).toEqual(['transit stage threw']);
    expect(await client.plan({ x: 0, y: 0 }, { x: 1, y: 1 }).then(() => 'ok', (e) => (e as Error).message)).toBe('timetables unavailable: transit stage threw');
  });
});

describe('CityClient people queries', () => {
  const setup = async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const pops: number[] = [];
    const city: any = { seed: 1, stats: { residents: 700000 } };
    const p = client.generate(1, 3000, () => {}, () => {}, () => {}, (n) => pops.push(n));
    const id = w.posted[0].jobId;
    w.emit({ type: 'city', jobId: id, city });
    await p;
    return { w, client, id, pops, city };
  };

  it('waits for the population, then resolves with the answer', async () => {
    const { w, client, id, pops, city } = await setup();
    const q = client.people<string[]>('search', 'mac');
    expect(w.posted.length).toBe(1); // nothing sent before the register exists
    w.emit({ type: 'population', jobId: id, residents: 123456 });
    expect(pops).toEqual([123456]);
    expect(city.stats.residents).toBe(123456);
    const req = w.posted[1];
    expect(req).toMatchObject({ type: 'people', jobId: id, query: 'search', arg: 'mac' });
    w.emit({ type: 'peopleAnswer', jobId: id, reqId: req.reqId + 1, answer: ['other'] });
    w.emit({ type: 'peopleAnswer', jobId: id, reqId: req.reqId, answer: ['x'] });
    expect(await q).toEqual(['x']);
    // once built, calls go straight out
    const q2 = client.people<number>('person', 'a.0.0');
    const req2 = w.posted[2];
    expect(req2).toMatchObject({ type: 'people', query: 'person', arg: 'a.0.0' });
    w.emit({ type: 'peopleAnswer', jobId: id, reqId: req2.reqId, answer: 5 });
    expect(await q2).toBe(5);
  });

  it('a new generate rejects pending people calls with "superseded"', async () => {
    const workers: FakeWorker[] = [];
    const client = new CityClient(() => { const w = new FakeWorker(); workers.push(w); return w; });
    const pops: number[] = [];
    const city1: any = { seed: 1, stats: { residents: 700000 } };
    const p = client.generate(1, 3000, () => {}, () => {}, () => {}, (n) => pops.push(n));
    workers[0].emit({ type: 'city', jobId: workers[0].posted[0].jobId, city: city1 });
    await p;
    const waiting = client.people('residents', 'x').then(() => 'resolved', (e) => (e as Error).message);
    client.generate(2, 3000);
    expect(await waiting).toBe('superseded');
    // and a late population from the dead worker changes nothing
    workers[0].emit({ type: 'population', jobId: workers[0].posted[0].jobId, residents: 1 });
    expect(pops).toEqual([]);
    expect(city1.stats.residents).toBe(700000);
  });

  it('a transit or planner failure after the city does not stop people queries', async () => {
    const { w, client, id } = await setup();
    const q = client.people<string>('person', 'a').then((x) => x, (e) => (e as Error).message);
    w.emit({ type: 'error', jobId: id, message: 'transit stage threw' });
    w.emit({ type: 'population', jobId: id, residents: 5 });
    const req = w.posted[1];
    expect(req).toMatchObject({ type: 'people', query: 'person' });
    w.emit({ type: 'peopleAnswer', jobId: id, reqId: req.reqId, answer: 'card' });
    expect(await q).toBe('card');
    expect(await client.plan({ x: 0, y: 0 }, { x: 1, y: 1 }).then(() => 'ok', (e) => (e as Error).message)).toBe('timetables unavailable: transit stage threw');
  });

  it('a failure of the city itself rejects people calls', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const p = client.generate(1, 3000).then(() => 'ok', (e) => (e as Error).message);
    const q = client.people('person', 'a').then(() => 'ok', (e) => (e as Error).message);
    w.emit({ type: 'error', jobId: w.posted[0].jobId, message: 'city threw' });
    expect(await p).toBe('city threw');
    expect(await q).toBe('city threw');
    expect(await client.people('person', 'b').then(() => 'ok', (e) => (e as Error).message)).toBe('no city');
  });

  it('a population failure rejects queued and later people calls', async () => {
    const { w, client, id } = await setup();
    const q = client.people('person', 'a').then(() => 'ok', (e) => (e as Error).message);
    w.emit({ type: 'error', jobId: id, scope: 'people', message: 'register threw' });
    expect(await q).toBe('population unavailable: register threw');
    expect(await client.people('person', 'b').then(() => 'ok', (e) => (e as Error).message)).toBe('population unavailable: register threw');
    // the plan path is not affected
    const j = client.plan({ x: 0, y: 0 }, { x: 1, y: 1 });
    w.emit({ type: 'journey', jobId: id, reqId: w.posted[w.posted.length - 1].reqId, journey: null });
    expect(await j).toBeNull();
  });

  it('one failed query rejects only that query', async () => {
    const { w, client, id } = await setup();
    w.emit({ type: 'population', jobId: id, residents: 1 });
    const q = client.people('person', 'a').then(() => 'ok', (e) => (e as Error).message);
    w.emit({ type: 'error', jobId: id, reqId: w.posted[1].reqId, message: 'bad query' });
    expect(await q).toBe('bad query');
  });

  it('a home call made before the population resolves after it; a new city rejects a pending one', async () => {
    const { w, client, id } = await setup();
    const h = client.people<{ plotId: string }>('home', 's1|L|0|2');
    expect(w.posted.length).toBe(1);
    w.emit({ type: 'population', jobId: id, residents: 9 });
    const req = w.posted[1];
    expect(req).toMatchObject({ type: 'people', jobId: id, query: 'home', arg: 's1|L|0|2' });
    w.emit({ type: 'peopleAnswer', jobId: id, reqId: req.reqId, answer: { plotId: 's1|L|0' } });
    expect(await h).toEqual({ plotId: 's1|L|0' });
    const stale = client.people('home', 's1|L|0|1').then(() => 'resolved', (e) => (e as Error).message);
    client.generate(2, 3000);
    expect(await stale).toBe('superseded');
  });

  it('without a city, people rejects', async () => {
    const client = new CityClient(() => new FakeWorker());
    await expect(client.people('person', 'a')).rejects.toThrow('no city');
  });

  it('holds game actions until the register is built, and rejects a refused one', async () => {
    const w = new FakeWorker();
    const client = new CityClient(() => w);
    const p = client.generate(1, 3000);
    const id = w.posted[0].jobId;
    w.emit({ type: 'city', jobId: id, city: { seed: 1 } });
    await p;
    const a = client.game<{ caseSeed: number }>({ kind: 'newCase', caseSeed: 4 });
    expect(w.posted.length).toBe(1);
    w.emit({ type: 'population', jobId: id, residents: 10 });
    expect(w.posted[1]).toMatchObject({ type: 'game', jobId: id, action: { kind: 'newCase', caseSeed: 4 } });
    w.emit({ type: 'gameAnswer', jobId: id, reqId: w.posted[1].reqId, answer: { caseSeed: 4 } });
    expect(await a).toEqual({ caseSeed: 4 });
    const b = client.game({ kind: 'staff', businessId: 'b', held: [], t: 540, acts: [] });
    w.emit({ type: 'error', jobId: id, reqId: w.posted[2].reqId, message: 'no case has been started' });
    await expect(b).rejects.toThrow('no case');
    const c = client.game({ kind: 'staff', businessId: 'b', held: [], t: 540, acts: [] });
    void client.generate(2, 3000);
    await expect(c).rejects.toThrow('superseded');
  });
});
