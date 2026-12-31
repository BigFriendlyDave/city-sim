// The parked cars as things to look for: each has a name of its own, a description and a number plate.
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { City, GEdge, Street } from '../model/types';
import { furnitureOf } from './furniture';
import { worldOf } from './scene';
import type { SceneCar } from './types';

export interface ParkedCar { id: string; at: Vec2; streetId: string; shape: SceneCar['shape']; colour: string; words: string; plate: string }

const COLOUR_WORDS: Record<string, string> = {
  '#c9cbcc': 'silver', '#8d9296': 'light grey', '#54595e': 'dark grey', '#34383d': 'black', '#e4e3dd': 'white',
  '#2f4a6b': 'dark blue', '#6d2a2a': 'dark red', '#3f5a4a': 'dark green', '#7a6f5c': 'brown', '#5b7f9b': 'light blue',
};
const SHAPE_WORDS: Record<SceneCar['shape'], string> = { hatch: 'hatchback', saloon: 'saloon', estate: 'estate', van: 'van' };
const LETTERS = 'BCDFGHJKLMNPRSTVWXY';

/** A car as anyone would describe it: 'dark red estate'. */
export const carWords = (c: { shape: SceneCar['shape']; colour: string }): string => `${COLOUR_WORDS[c.colour]} ${SHAPE_WORDS[c.shape]}`;

/** Four figures and two letters. */
export function plateOf(city: City, id: string): string {
  const rng = makeRng(deriveSeed(city.seed, `plate:${id}`));
  const first = rng.int(0, LETTERS.length - 1);
  let second = rng.int(0, LETTERS.length - 2);
  if (second >= first) second++; // never the same letter twice
  return `${rng.int(1000, 9999)} ${LETTERS[first]}${LETTERS[second]}`;
}

/** No car stands further than this from the middle of its road (m). */
const ROAD = 12;

const edgeMaps = new WeakMap<City, Map<number, GEdge>>();
function edgesOf(city: City): Map<number, GEdge> {
  let m = edgeMaps.get(city);
  if (!m) edgeMaps.set(city, (m = new Map(city.roads.edges.map((e) => [e.id, e]))));
  return m;
}

/** By the network that they keep clear of, which comes a little after the city does. */
const carMaps = new WeakMap<City, { transit: City['transit']; on: Map<number, ParkedCar[]> }>();
function onEdge(city: City, e: GEdge): ParkedCar[] {
  if (e.streetId === undefined) return [];
  let c = carMaps.get(city);
  if (!c || c.transit !== city.transit) carMaps.set(city, (c = { transit: city.transit, on: new Map() }));
  const m = c.on;
  let l = m.get(e.id);
  if (!l) m.set(e.id, (l = furnitureOf(worldOf(city), e).cars.map((c) => ({ id: c.id, at: c.at, streetId: e.streetId!, shape: c.shape, colour: c.colour, words: carWords(c), plate: plateOf(city, c.id) }))));
  return l;
}

/** Every car parked along a street. */
export const carsOn = (city: City, street: Street): ParkedCar[] => street.edgeIds.flatMap((id) => onEdge(city, edgesOf(city).get(id)!));

/** Every car parked within `r` of a point, on any street or on one. */
export const carsAround = (city: City, at: Vec2, r: number, streetId?: string): ParkedCar[] =>
  [...worldOf(city).roads.query({ minX: at.x - r, minY: at.y - r, maxX: at.x + r, maxY: at.y + r })].filter((e) => (streetId === undefined || e.streetId === streetId) && projectToPolyline(e.pts, at).dist <= r + ROAD).flatMap((e) => onEdge(city, e)).filter((c) => dist(c.at, at) <= r);

/** Every car along one stretch of road, by the start of their ids. */
export const carsOnBlock = (city: City, block: string): ParkedCar[] => { const e = edgesOf(city).get(Number(block)); return e ? onEdge(city, e) : []; };

/** The car of this id, or null. */
export function carById(city: City, id: string): ParkedCar | null {
  const e = edgesOf(city).get(Number(id.split(':')[0]));
  return (e && onEdge(city, e).find((c) => c.id === id)) ?? null;
}
