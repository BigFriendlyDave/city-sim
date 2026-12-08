import { generateCity } from '../gen/city';

export type GenRequest = { type: 'generate'; seed: number; size: number; jobId: number };
export type GenResponse =
  | { type: 'progress'; jobId: number; stage: string; frac: number }
  | { type: 'city'; jobId: number; city: import('../model/types').City };

const scope = self as unknown as {
  postMessage(m: GenResponse): void;
  onmessage: ((e: { data: GenRequest }) => void) | null;
};

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type !== 'generate') return;
  const city = generateCity(m.seed, {
    size: m.size,
    onProgress: (stage, frac) => scope.postMessage({ type: 'progress', jobId: m.jobId, stage, frac }),
  });
  scope.postMessage({ type: 'city', jobId: m.jobId, city });
};
