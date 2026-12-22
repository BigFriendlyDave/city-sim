import type { Vec2 } from '../core/geom';
import type { City, TransitNetwork } from '../model/types';
import type { Journey } from '../transit/planner';
import type { GameAction } from '../game/protocol';
import type { PeopleQuery } from './genWorker';

export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: any) => void) | null;
}

interface Pending { resolve: (j: Journey | null) => void; reject: (e: unknown) => void }
/** A people query or game action: `body` is the message but for the ids. */
interface PendingPeople { resolve: (a: any) => void; reject: (e: unknown) => void; body: { type: 'people'; query: PeopleQuery; arg: string } | { type: 'game'; action: GameAction } }

interface Job {
  worker: WorkerLike;
  jobId: number;
  /** Settled once the city has arrived (the worker then stays open for transit and plans). */
  cityDone: boolean;
  resolve: (c: City) => void;
  reject: (e: unknown) => void;
  plans: Map<number, Pending>;
  /** The city itself, once it has arrived (its head count is updated when the register is built). */
  city?: City;
  /** People queries and game actions by request id; those in `waiting` have not been sent yet (the register is not built). */
  people: Map<number, PendingPeople>;
  waiting: number[];
  populated?: boolean;
  /** Set once the register failed: every people query is rejected with it. */
  peopleFailed?: Error;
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
    for (const p of job.people.values()) p.reject(err);
    job.people.clear();
    job.waiting.length = 0;
  }

  generate(
    seed: number,
    size: number,
    onProgress: (stage: string, frac: number) => void = () => {},
    onTransit: (t: TransitNetwork) => void = () => {},
    onTransitError: (message: string) => void = () => {},
    onPopulation: (residents: number) => void = () => {},
  ): Promise<City> {
    if (this.job) this.end(this.job, new Error('superseded'));
    const jobId = this.nextId++;
    const worker = this.makeWorker();
    return new Promise<City>((resolve, reject) => {
      const job: Job = { worker, jobId, cityDone: false, resolve, reject, plans: new Map(), people: new Map(), waiting: [] };
      this.job = job;
      worker.onmessage = (e) => {
        const m = e.data;
        if (!m || m.jobId !== jobId) return;
        if (m.type === 'progress') onProgress(m.stage, m.frac);
        else if (m.type === 'city') { job.cityDone = true; job.city = m.city as City; resolve(m.city as City); }
        else if (m.type === 'transit') onTransit(m.transit as TransitNetwork);
        else if (m.type === 'population') {
          job.populated = true;
          if (job.city?.stats) job.city.stats.residents = m.residents as number;
          onPopulation(m.residents as number);
          for (const reqId of job.waiting.splice(0)) {
            const p = job.people.get(reqId);
            if (p) worker.postMessage({ ...p.body, jobId, reqId });
          }
        } else if (m.type === 'peopleAnswer' || m.type === 'gameAnswer') {
          const p = job.people.get(m.reqId);
          if (p) { job.people.delete(m.reqId); p.resolve(m.answer); }
        } else if (m.type === 'journey') {
          const p = job.plans.get(m.reqId);
          if (p) { job.plans.delete(m.reqId); p.resolve(m.journey as Journey | null); }
        } else if (m.type === 'error') {
          const msg = String(m.message);
          if (m.reqId !== undefined) {
            // one plan, people query or game action failed; the worker carries on
            const p = job.plans.get(m.reqId);
            if (p) { job.plans.delete(m.reqId); p.reject(new Error(msg)); }
            const q = job.people.get(m.reqId);
            if (q) { job.people.delete(m.reqId); q.reject(new Error(msg)); }
          } else if (m.scope === 'people') {
            // the register failed: the map and the planner are unaffected, only people queries are rejected
            if (!job.peopleFailed) {
              job.peopleFailed = new Error(`population unavailable: ${msg}`);
              for (const q of job.people.values()) q.reject(job.peopleFailed);
              job.people.clear();
              job.waiting.length = 0;
            }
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

  /**
   * Ask the people register (`residents` of a plot id, `person` card, `staff` of a business id, `neighbours`, `search`,
   * `home` of `${plotId}|${dwelling}`: a `HomeView` or null).
   * Held back until the register is built; rejected when the city is replaced or the register failed.
   */
  people<T>(query: PeopleQuery, arg: string): Promise<T> {
    return this.ask<T>({ type: 'people', query, arg });
  }

  /**
   * One action of a case (see `game/protocol`), held back and rejected as people queries are. Also rejected if no
   * `newCase` has been answered for this city.
   */
  game<T>(action: GameAction): Promise<T> {
    return this.ask<T>({ type: 'game', action });
  }

  private ask<T>(body: PendingPeople['body']): Promise<T> {
    const job = this.job;
    if (!job) return Promise.reject(new Error('no city'));
    if (job.peopleFailed) return Promise.reject(job.peopleFailed);
    const reqId = this.nextReq++;
    return new Promise<T>((resolve, reject) => {
      job.people.set(reqId, { resolve, reject, body });
      if (job.populated) job.worker.postMessage({ ...body, jobId: job.jobId, reqId });
      else job.waiting.push(reqId);
    });
  }
}
