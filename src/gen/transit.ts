import type { TransitNetwork } from '../model/types';
import type { Pipeline } from './city';
import { railRoutes } from './transit/rail';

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

/** The transit network of a finished stage-1 city: rail routes and stops. */
export function buildTransit(_seed: number, p: Pipeline): TransitNetwork {
  const { routes, stops } = railRoutes(p.rail, p.transfers);
  return { routes, stops, interchanges: [] };
}
