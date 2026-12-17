import type { Vec2 } from '../core/geom';
import type { City, TransitNetwork } from '../model/types';
import type { Journey } from '../transit/planner';

export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: any) => void) | null;
}

interface Pending { resolve: (j: Journey | null) => void; reject: (e: unknown) => void }

interface Job {
  worker: WorkerLike;
  jobId: number;
  /** Settled once the city has arrived (the worker then stays open for transit and plans). */
  cityDone: boolean;
  resolve: (c: City) => void;
  reject: (e: unknown) => void;
  plans: Map<number, Pending>;
  /** Set once the worker reports that the network or the planner failed: every plan is then rejected with it. */
  failed?: Error;
}

/**
 * Runs generation in a worker. The worker posts the city, then its transit network, and then answers journey
 * plans until the next city replaces it.
 */
export class CityClient {
  private job: Job | null = null;
  private nextId = 1;
  private nextReq = 1;

  constructor(private readonly makeWorker: () => WorkerLike) {}

  private end(job: Job, err: Error): void {
    if (this.job === job) this.job = null;
    job.worker.onmessage = null;
    job.worker.onerror = null;
    job.worker.terminate();
    if (!job.cityDone) job.reject(err);
    for (const p of job.plans.values()) p.reject(err);
    job.plans.clear();
  }

  generate(
    seed: number,
    size: number,
    onProgress: (stage: string, frac: number) => void = () => {},
    onTransit: (t: TransitNetwork) => void = () => {},
    onTransitError: (message: string) => void = () => {},
  ): Promise<City> {
    if (this.job) this.end(this.job, new Error('superseded'));
    const jobId = this.nextId++;
    const worker = this.makeWorker();
    return new Promise<City>((resolve, reject) => {
      const job: Job = { worker, jobId, cityDone: false, resolve, reject, plans: new Map() };
      this.job = job;
      worker.onmessage = (e) => {
        const m = e.data;
        if (!m || m.jobId !== jobId) return;
        if (m.type === 'progress') onProgress(m.stage, m.frac);
        else if (m.type === 'city') { job.cityDone = true; resolve(m.city as City); }
        else if (m.type === 'transit') onTransit(m.transit as TransitNetwork);
        else if (m.type === 'journey') {
          const p = job.plans.get(m.reqId);
          if (p) { job.plans.delete(m.reqId); p.resolve(m.journey as Journey | null); }
        } else if (m.type === 'error') {
          const msg = String(m.message);
          if (m.reqId !== undefined) {
            // one plan failed; the worker carries on
            const p = job.plans.get(m.reqId);
            if (p) { job.plans.delete(m.reqId); p.reject(new Error(msg)); }
          } else if (!job.cityDone) this.end(job, new Error(msg));
          else if (!job.failed) {
            // the network or the planner's graph failed after the map: no plan can be answered
            job.failed = new Error(`timetables unavailable: ${msg}`);
            for (const p of job.plans.values()) p.reject(job.failed);
            job.plans.clear();
            onTransitError(msg);
          }
        }
      };
      worker.onerror = (e) => this.end(job, e instanceof Error ? e : new Error(String(e?.message ?? 'worker error')));
      worker.postMessage({ type: 'generate', seed, size, jobId });
    });
  }

  /** The fastest journey between two points in the current city (answered once its transit network is built). */
  plan(from: Vec2, to: Vec2): Promise<Journey | null> {
    const job = this.job;
    if (!job) return Promise.reject(new Error('no city'));
    if (job.failed) return Promise.reject(job.failed);
    const reqId = this.nextReq++;
    return new Promise<Journey | null>((resolve, reject) => {
      job.plans.set(reqId, { resolve, reject });
      job.worker.postMessage({ type: 'plan', jobId: job.jobId, reqId, from, to });
    });
  }
}
