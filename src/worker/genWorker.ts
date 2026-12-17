import { generateCity } from '../gen/city';
import type { Vec2 } from '../core/geom';
import type { City, TransitNetwork } from '../model/types';
import { buildJourneyGraph, planJourney } from '../transit/planner';
import type { Journey, JourneyGraph } from '../transit/planner';

export type GenRequest =
  | { type: 'generate'; seed: number; size: number; jobId: number }
  | { type: 'plan'; jobId: number; reqId: number; from: Vec2; to: Vec2 };
export type GenResponse =
  | { type: 'progress'; jobId: number; stage: string; frac: number }
  | { type: 'city'; jobId: number; city: City }
  | { type: 'transit'; jobId: number; transit: TransitNetwork }
  | { type: 'journey'; jobId: number; reqId: number; journey: Journey | null }
  /** Something threw: a plan (reqId), else generation, the network or the planner's graph. */
  | { type: 'error'; jobId: number; reqId?: number; message: string };

const scope = self as unknown as {
  postMessage(m: GenResponse): void;
  onmessage: ((e: { data: GenRequest }) => void) | null;
};

let graph: JourneyGraph | null = null;
/** Plans that arrive before the journey graph is built. */
const queued: Extract<GenRequest, { type: 'plan' }>[] = [];

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
let broken = false;

const answer = (m: Extract<GenRequest, { type: 'plan' }>): void => {
  try {
    scope.postMessage({ type: 'journey', jobId: m.jobId, reqId: m.reqId, journey: planJourney(graph!, m.from, m.to) });
  } catch (e) {
    scope.postMessage({ type: 'error', jobId: m.jobId, reqId: m.reqId, message: messageOf(e) });
  }
};

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'plan') {
    if (graph) answer(m); else if (!broken) queued.push(m);
    return;
  }
  if (m.type !== 'generate') return;
  // the city goes to the map first; its transit network follows, then the planner is ready
  try {
    const city = generateCity(m.seed, {
      size: m.size,
      onProgress: (stage, frac) => scope.postMessage({ type: 'progress', jobId: m.jobId, stage, frac }),
      onCity: (c) => scope.postMessage({ type: 'city', jobId: m.jobId, city: c }),
    });
    scope.postMessage({ type: 'transit', jobId: m.jobId, transit: city.transit! });
    graph = buildJourneyGraph(city);
  } catch (e) {
    broken = true;
    queued.length = 0;
    scope.postMessage({ type: 'error', jobId: m.jobId, message: messageOf(e) });
    return;
  }
  for (const q of queued.splice(0)) answer(q);
};
