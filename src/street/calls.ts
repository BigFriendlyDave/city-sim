// What the boards in the stations say: the next trains, from the timetable that the trains themselves run by.
import { dist } from '../core/geom';
import type { City } from '../model/types';
import { PLATFORM, platformsOf } from './platforms';
import { besideAt, placeOn } from './running';
import type { Service } from './running';
import { worldOf } from './scene';
import type { ScenePlatform } from './types';
import { trainServices } from './services';

/** A train at a station: where it goes to, or comes from, its platform (from 1; 0 if none) and in how many seconds it leaves or comes in. */
export interface Call { place: string; colour: string; platform: number; due: number }
interface Regular { service: Service; place: string; platform: number; at: number }
const caches = new WeakMap<City, Map<number, { from: Regular[]; to: Regular[] }>>();

const short = (name: string): string => name.replace(/ Station$/, '');

/** The platform that a train stands at, from among its station's: the one beside the track that it is on; null if none is. */
export function platformFor(platforms: ScenePlatform[], v: Service, s: number): ScenePlatform | null {
  const { at, dir } = placeOn(v, s), o = besideAt(v, s), train = { x: at.x + dir.y * o, y: at.y - dir.x * o };
  let out: ScenePlatform | null = null, near: number = PLATFORM.far;
  for (const f of platforms) {
    const i = Math.floor(f.pts.length / 2), p = f.pts[i], q = f.pts[i - 1], l = dist(p, q), u = { x: (p.x - q.x) / l, y: (p.y - q.y) / l }, off = f.side * PLATFORM.near;
    const d = dist(train, { x: p.x - u.y * off, y: p.y + u.x * off });
    if (d < near) { near = d; out = f; }
  }
  return out;
}

function regular(city: City, node: number): { from: Regular[]; to: Regular[] } {
  let all = caches.get(city);
  if (!all) { all = new Map(); caches.set(city, all); }
  let out = all.get(node);
  if (out) return out;
  out = { from: [], to: [] };
  // the network comes a little after the city does
  if (!city.transit) return out;
  all.set(node, out);
  const platforms = platformsOf(worldOf(city), node), names = new Map(city.transit.stops.map((s) => [s.id, s.name]));
  for (const v of trainServices(city)) {
    const ids = v.way > 0 ? v.route.stopIds : [...v.route.stopIds].reverse(), last = ids.length - 1;
    ids.forEach((id, k) => {
      if (id !== `r${node}`) return;
      // the platform is the one that the train stands at, on whichever track that is
      const { s, from, till } = v.stops[k], platform = platformFor(platforms, v, s)?.number ?? 0;
      if (k < last) out!.from.push({ service: v, place: short(names.get(ids[last])!), platform, at: till });
      if (k > 0) out!.to.push({ service: v, place: short(names.get(ids[0])!), platform, at: from });
    });
  }
  return out;
}

/** The next `n` trains that leave (`from`) a station, or come in to it (`to`), at a time (s): all, or those at one platform. */
export function nextCalls(city: City, node: number, way: 'from' | 'to', t: number, n: number, platform?: number): Call[] {
  const out: (Call & { id: string })[] = [];
  for (const { service: v, place, platform: p, at } of regular(city, node)[way]) {
    if (platform !== undefined && p !== platform) continue;
    // to a thousandth, so that two that leave together keep their order
    const first = Math.round(((((v.phase + at - t) % v.every) + v.every) % v.every) * 1000) / 1000;
    for (let k = 0; k < n; k++) out.push({ place, colour: v.route.colour, platform: p, due: first + k * v.every, id: v.id });
  }
  return out.sort((a, b) => a.due - b.due || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, n).map(({ id: _, ...c }) => c);
}

/** How a board puts it. */
export const dueIn = (s: number): string => (s < 30 ? 'Due' : `${Math.round(s / 60)} min`);
