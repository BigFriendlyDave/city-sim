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
});
