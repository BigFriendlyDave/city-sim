import type { Interchange, TransitNetwork, TransitStop } from '../model/types';
import { buildWalkGraph, walkFrom } from '../transit/walk';
import type { WalkGraph } from '../transit/walk';
import type { Pipeline } from './city';
import { railRoutes } from './transit/rail';
import { planUnderground } from './transit/underground';
import { GridFrame } from './rail/cost';
import type { CostCtx } from './rail/cost';
import { Mask } from './geomutil';

/** Average speeds (km/h), stops included. */
export const RAIL_KMH = 45;
export const UNDERGROUND_KMH = 30;
export const WALK_KMH = 5;
/** Minutes between services, by line kind (rail) or mode (underground). */
export const HEADWAY = { mainline: 15, lowlevel: 30, underground: 4 } as const;
/** Longest walk (m, along roads) between two stops' entrances that counts as an interchange. */
export const INTERCHANGE_M = 150;

/** Minutes to cover `metres` at `kmh`. */
export const minutesAt = (metres: number, kmh: number): number => (metres / 1000 / kmh) * 60;

/** Every pair of stops of different routes (sharing none) whose entrances lie within INTERCHANGE_M walk of each other, sorted by (a, b), with a < b. */
export function findInterchanges(stops: TransitStop[], g: WalkGraph): Interchange[] {
  const atNode = new Map<number, TransitStop[]>();
  for (const s of stops) {
    const l = atNode.get(s.entrance);
    if (l) l.push(s); else atNode.set(s.entrance, [s]);
  }
  const out: Interchange[] = [];
  for (const s of stops) {
    for (const [node, metres] of walkFrom(g, s.entrance, INTERCHANGE_M)) {
      for (const o of atNode.get(node) ?? []) {
        if (s.id < o.id && !s.routeIds.some((r) => o.routeIds.includes(r))) out.push({ a: s.id, b: o.id, metres, minutes: minutesAt(metres, WALK_KMH) });
      }
    }
  }
  return out.sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0));
}

/** The transit network of a finished stage-1 city: rail and underground routes and stops, and the walks between nearby stops. */
export function buildTransit(seed: number, p: Pipeline): TransitNetwork {
  const rail = railRoutes(p.rail, p.transfers);
  const ctx: CostCtx = {
    size: p.size, k: p.size / 15000, t: p.t, water: p.w, grid: new GridFrame(p.gridPolygon),
    roadMask: new Mask(p.size), railMask: new Mask(p.size),
  };
  const ug = planUnderground(seed, p, rail.stops, ctx);
  const routes = [...rail.routes, ...ug.routes];
  const stops = [...rail.stops, ...ug.stops];
  return { routes, stops, interchanges: findInterchanges(stops, buildWalkGraph(p.g)) };
}
