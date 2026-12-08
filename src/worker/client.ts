import type { City } from '../model/types';

export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: any) => void) | null;
}

interface Job {
  worker: WorkerLike;
  jobId: number;
  resolve: (c: City) => void;
  reject: (e: unknown) => void;
}

export class CityClient {
  private job: Job | null = null;
  private nextId = 1;

  constructor(private readonly makeWorker: () => WorkerLike) {}

  generate(seed: number, size: number, onProgress: (stage: string, frac: number) => void = () => {}): Promise<City> {
    if (this.job) {
      const old = this.job;
      this.job = null;
      old.worker.onmessage = null;
      old.worker.onerror = null;
      old.worker.terminate();
      old.reject(new Error('superseded'));
    }
    const jobId = this.nextId++;
    const worker = this.makeWorker();
    return new Promise<City>((resolve, reject) => {
      const job: Job = { worker, jobId, resolve, reject };
      this.job = job;
      const finish = () => {
        if (this.job === job) this.job = null;
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
      };
      worker.onmessage = (e) => {
        const m = e.data;
        if (!m || m.jobId !== jobId) return;
        if (m.type === 'progress') onProgress(m.stage, m.frac);
        else if (m.type === 'city') { finish(); resolve(m.city as City); }
      };
      worker.onerror = (e) => { finish(); reject(e instanceof Error ? e : new Error(String(e?.message ?? 'worker error'))); };
      worker.postMessage({ type: 'generate', seed, size, jobId });
    });
  }
}
