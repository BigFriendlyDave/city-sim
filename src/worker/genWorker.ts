import { generateCity } from '../gen/city';
import type { Vec2 } from '../core/geom';
import type { City, TransitNetwork } from '../model/types';
import { buildJourneyGraph, planJourney } from '../transit/planner';
import type { Journey, JourneyGraph } from '../transit/planner';
import { madeAt, relay, relayPath, relayTransit, wayIn } from '../street/termini';
import type { Swap } from '../street/termini';
import { buildPopulation } from '../people/population';
import { neighbours, personCard, residentsOfPlot, searchPeople, staffList } from '../people/query';
import type { Population } from '../people/types';
import { homeView, parseHomeArg } from '../homes/query';
import { caseFile, play } from '../game/play';
import type { GameAction } from '../game/protocol';
import { buildRing } from '../game/ring';
import type { Ring } from '../game/types';

export type GenRequest =
  | { type: 'generate'; seed: number; size: number; jobId: number }
  | { type: 'plan'; jobId: number; reqId: number; from: Vec2; to: Vec2 }
  | { type: 'people'; jobId: number; reqId: number; query: PeopleQuery; arg: string }
  /** One action of a case; `newCase` comes first. */
  | { type: 'game'; jobId: number; reqId: number; action: GameAction };
export type PeopleQuery = 'residents' | 'person' | 'staff' | 'neighbours' | 'search' | 'home';
export type GenResponse =
  | { type: 'progress'; jobId: number; stage: string; frac: number }
  | { type: 'city'; jobId: number; city: City }
  | { type: 'transit'; jobId: number; transit: TransitNetwork }
  | { type: 'journey'; jobId: number; reqId: number; journey: Journey | null }
  /** The people register is built: the real head count. Queries are answered from now on. */
  | { type: 'population'; jobId: number; residents: number }
  | { type: 'peopleAnswer'; jobId: number; reqId: number; answer: unknown }
  | { type: 'gameAnswer'; jobId: number; reqId: number; answer: unknown }
  /** Something threw: a plan, people query or game action (reqId), else generation, the network or the planner's graph; `scope: 'people'` is the register. */
  | { type: 'error'; jobId: number; reqId?: number; scope?: 'people'; message: string };

const scope = self as unknown as {
  postMessage(m: GenResponse): void;
  onmessage: ((e: { data: GenRequest }) => void) | null;
};

let graph: JourneyGraph | null = null;
let swaps: Swap[] = [];
let laidRail: City['rail'] | null = null;
let theCity: City | null = null;
let pop: Population | null = null;
let popBroken = false;
/** The ring of the case in play. It never leaves the worker. */
let ring: Ring | null = null;
/** People queries and game actions that arrive before the register is built. */
const queuedPeople: Extract<GenRequest, { type: 'people' | 'game' }>[] = [];
/** Plans that arrive before the journey graph is built. */
const queued: Extract<GenRequest, { type: 'plan' }>[] = [];

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
let broken = false;

const answer = (m: Extract<GenRequest, { type: 'plan' }>): void => {
  try {
    // it knows the stations by where they were generated, and the map by where they are laid out
    const rail = laidRail!, j = planJourney(graph!, madeAt(m.from, theCity!, rail), madeAt(m.to, theCity!, rail));
    if (j && swaps.length) {
      j.legs = j.legs.map((l, i) => {
        if (l.kind === 'ride') return { ...l, path: relayPath([...l.path], swaps) };
        if (l.kind !== 'walk') return l;
        const path = i === j.legs.length - 1 ? wayIn(l.path, m.to, rail) : l.path;
        return { ...l, path: i ? path : wayIn([...path].reverse(), m.from, rail).reverse() };
      });
    }
    scope.postMessage({ type: 'journey', jobId: m.jobId, reqId: m.reqId, journey: j });
  } catch (e) {
    scope.postMessage({ type: 'error', jobId: m.jobId, reqId: m.reqId, message: messageOf(e) });
  }
};

const answerPeople = (m: Extract<GenRequest, { type: 'people' }>): void => {
  try {
    const city = theCity!, p = pop!;
    let a: unknown;
    switch (m.query) {
      case 'residents': a = residentsOfPlot(city, p, m.arg); break;
      case 'person': a = personCard(city, p, m.arg); break;
      case 'staff': a = staffList(city, p, m.arg, 200); break;
      case 'neighbours': a = neighbours(city, p, m.arg); break;
      case 'search': a = searchPeople(city, p, m.arg, 30); break;
      case 'home': { const h = parseHomeArg(m.arg); a = h ? homeView(city, p, h.plotId, h.dwelling) : null; break; }
      default: throw new Error(`unknown people query ${String((m as { query: unknown }).query)}`);
    }
    scope.postMessage({ type: 'peopleAnswer', jobId: m.jobId, reqId: m.reqId, answer: a });
  } catch (e) {
    scope.postMessage({ type: 'error', jobId: m.jobId, reqId: m.reqId, message: messageOf(e) });
  }
};

const answerGame = (m: Extract<GenRequest, { type: 'game' }>): void => {
  try {
    const city = theCity!, p = pop!;
    let a: unknown;
    if (m.action.kind === 'newCase') {
      ring = null;
      ring = buildRing(city, p, m.action.caseSeed);
      a = caseFile(city, p, ring);
    } else {
      if (!ring) throw new Error('no case has been started');
      // the ring's secret: for development and the end-to-end test on this machine, never the live page
      if (m.action.kind === 'debugRing' && !(import.meta.env.DEV || ['127.0.0.1', 'localhost'].includes(globalThis.location?.hostname))) {
        throw new Error('not available');
      }
      a = play(city, p, ring, m.action);
    }
    scope.postMessage({ type: 'gameAnswer', jobId: m.jobId, reqId: m.reqId, answer: a });
  } catch (e) {
    scope.postMessage({ type: 'error', jobId: m.jobId, reqId: m.reqId, message: messageOf(e) });
  }
};

const answerQueued = (m: Extract<GenRequest, { type: 'people' | 'game' }>): void => {
  if (m.type === 'people') answerPeople(m); else answerGame(m);
};

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'people' || m.type === 'game') {
    if (pop) answerQueued(m); else if (!popBroken) queuedPeople.push(m);
    return;
  }
  if (m.type === 'plan') {
    if (graph) answer(m); else if (!broken) queued.push(m);
    return;
  }
  if (m.type !== 'generate') return;
  theCity = null; pop = null; ring = null; popBroken = false; queuedPeople.length = 0;
  // the city goes to the map first; its transit network follows, then the planner is ready. The people register
  // needs only the city, so it is built whether or not the network or the planner's graph fail.
  let city: City;
  try {
    city = generateCity(m.seed, {
      size: m.size,
      onProgress: (stage, frac) => scope.postMessage({ type: 'progress', jobId: m.jobId, stage, frac }),
      onCity: (c) => {
        // the map draws the railway as it is laid out; everything here goes on using it as it was generated
        const laid = relay(c);
        swaps = laid.swaps;
        laidRail = laid.rail;
        scope.postMessage({ type: 'city', jobId: m.jobId, city: swaps.length ? { ...c, rail: laid.rail, roads: laid.roads, generated: { edges: c.rail.edges } } : c });
      },
    });
  } catch (e) {
    broken = true; popBroken = true;
    queued.length = 0; queuedPeople.length = 0;
    scope.postMessage({ type: 'error', jobId: m.jobId, message: messageOf(e) });
    return;
  }
  theCity = city;
  try {
    scope.postMessage({ type: 'transit', jobId: m.jobId, transit: relayTransit(city.transit!, swaps) });
    graph = buildJourneyGraph(city);
  } catch (e) {
    broken = true;
    queued.length = 0;
    scope.postMessage({ type: 'error', jobId: m.jobId, message: messageOf(e) });
  }
  for (const q of queued.splice(0)) answer(q);
  // the people register comes last (after a turn, so plans already waiting are answered first)
  const jobId = m.jobId;
  setTimeout(() => {
    if (theCity !== city) return; // a newer city replaced this one
    let built: Population;
    try {
      built = buildPopulation(city);
    } catch (err) {
      popBroken = true;
      queuedPeople.length = 0;
      scope.postMessage({ type: 'error', jobId, scope: 'people', message: messageOf(err) });
      return;
    }
    pop = built;
    scope.postMessage({ type: 'population', jobId, residents: built.count });
    for (const q of queuedPeople.splice(0)) answerQueued(q);
  }, 0);
};
