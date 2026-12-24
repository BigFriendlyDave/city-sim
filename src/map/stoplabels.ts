import type { Camera } from './camera';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, TransitNetwork, TransitStop } from '../model/types';
import { stopAt } from './picking';
import { onScreen } from './placed';
import type { Box, Placed } from './placed';
import { stopMode } from './search';
import { BUS_STOP_R, BUS_STOP_RING, COLORS, SELECT_R_PX, STATION_NAME_MIN_Z, STATION_R_PX } from './style';

/** Zoom levels from which subway/tram stops and bus stops are named; stops repeating a name within STOP_REPEAT_M are not. */
export const STOP_NAME_MIN_Z = STATION_NAME_MIN_Z;
export const BUS_NAME_MIN_Z = 6;
export const STOP_REPEAT_M = 150;

/** Names shown so far this frame, with their world positions. */
export class NameLog {
  private readonly byName = new Map<string, Vec2[]>();
  add(name: string, at: Vec2): void {
    const l = this.byName.get(name);
    if (l) l.push(at); else this.byName.set(name, [at]);
  }
  /** A station name also counts as shown under its base name, without a trailing " Station" or " Central". */
  addStation(name: string, at: Vec2): void {
    this.add(name, at);
    const base = name.replace(/\s(Station|Central)$/, '');
    if (base !== name) this.add(base, at);
  }
  /** Whether `name` was added within m metres of `at`. */
  near(name: string, at: Vec2, m: number): boolean {
    const l = this.byName.get(name);
    if (!l) return false;
    for (const p of l) if (dist(p, at) <= m) return true;
    return false;
  }
}

export interface StopLabel { stopId: string; text: string; x: number; y: number; box: Box; colour: string; bus: boolean }

/** Non-rail stops in one grid per kind (the mode of a stop's first route), and the bus colour. */
interface StopIndex { rapid: SpatialGrid<TransitStop>; bus: SpatialGrid<TransitStop>; busColour: string }
const stopIndices = new WeakMap<TransitNetwork, StopIndex>();

function stopIndexFor(city: City, t: TransitNetwork): StopIndex {
  let ix = stopIndices.get(t);
  if (ix) return ix;
  const size = city.size;
  ix = { rapid: new SpatialGrid<TransitStop>(size, 250), bus: new SpatialGrid<TransitStop>(size, 250), busColour: t.routes.find((r) => r.mode === 'bus')?.colour ?? COLORS.stationText };
  for (const stop of t.stops) {
    if (stop.railNode !== undefined) continue;
    // named where its marker is: a subway stop at its entrance
    const at = stopAt(city, stop);
    (stopMode(t, stop) === 'bus' ? ix.bus : ix.rapid).insert({ ...stop, at }, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y });
  }
  stopIndices.set(t, ix);
  return ix;
}

/** Screen px from a stop's centre to its name's left edge: past the marker, plus a gap. */
export const stopLabelDx = (bus: boolean): number => (bus ? BUS_STOP_R + BUS_STOP_RING + 3 : STATION_R_PX + 4);
/** The same for the selected station's name, which must clear the selection ring. */
export const SELECTED_LABEL_DX = SELECT_R_PX + 4;
export const isSelected = (at: Vec2, selected: Vec2 | undefined): boolean => !!selected && dist(at, selected) < 0.5;

/**
 * Stop names that fit, in placement order. which 'rapid' = underground and tram stops (z >= STOP_NAME_MIN_Z),
 * 'bus' = bus stops (z >= BUS_NAME_MIN_Z). Stops in view (plus 40 px) are tried busiest first, then by id; each
 * placed box is added to `placed`, each name to `log`. x, y: the text's left-middle anchor in screen px.
 * measure(text) gives the width in px at that kind's font.
 */
export function placeStopLabels(city: City, cam: Camera, z: number, which: 'rapid' | 'bus',
  measure: (text: string) => number, placed: Placed, log: NameLog, selected?: Vec2): StopLabel[] {
  const bus = which === 'bus';
  const t = city.transit;
  if (!t || z < (bus ? BUS_NAME_MIN_Z : STOP_NAME_MIN_Z)) return [];
  const tl = cam.toWorld(-40, -40), br = cam.toWorld(cam.w + 40, cam.h + 40);
  const ix = stopIndexFor(city, t);
  const cands = ix[which].query({ minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y })
    .filter((s) => s.at.x >= tl.x && s.at.x <= br.x && s.at.y >= tl.y && s.at.y <= br.y);
  cands.sort((a, b) => b.routeIds.length - a.routeIds.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const colour = bus ? ix.busColour : COLORS.stationText;
  const dx = stopLabelDx(bus);
  const out: StopLabel[] = [];
  for (const stop of cands) {
    const s = cam.toScreen(stop.at.x, stop.at.y);
    const x = s.x + (isSelected(stop.at, selected) ? SELECTED_LABEL_DX : dx), y = s.y;
    const box = { x0: x - 2, y0: y - 8, x1: x + measure(stop.name) + 2, y1: y + 8 };
    if (!onScreen(box, cam) || !placed.free(box) || log.near(stop.name, stop.at, STOP_REPEAT_M)) continue;
    placed.add(box);
    log.add(stop.name, stop.at);
    out.push({ stopId: stop.id, text: stop.name, x, y, box, colour, bus });
  }
  return out;
}
