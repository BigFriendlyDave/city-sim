import type { Vec2 } from '../core/geom';
import type { Course, Courses } from '../gen/courses';

export const GENERATOR_VERSION = 2;

export interface Terrain {
  size: number;
  cell: number;
  w: number;
  h: number;
  /** row-major, metres */
  height: Float32Array;
  /** River courses the valleys are carved along. */
  courses: Courses;
  /** Valley floor level along each course (read with floorLevelAt). */
  floors: ValleyFloor[];
  /** exposed for tests only */
  debug?: { drumlins: { x: number; y: number; len: number; wid: number; angle: number }[] };
}
/** Floor level along a course, per course vertex (linear between vertices): chainage and level. */
export interface ValleyFloor { id: Course['id']; s: number[]; level: number[] }
export type RoadClass = 'motorway' | 'main' | 'local' | 'lane' | 'footpath';
export interface GNode { id: number; x: number; y: number }
export interface GEdge { id: number; a: number; b: number; pts: Vec2[] /* includes endpoints */; cls: RoadClass; width: number; bridge: boolean; streetId?: string }
export interface Graph { nodes: GNode[]; edges: GEdge[] }
export type WaterKind = 'river' | 'tributary' | 'canal' | 'dock';
export interface WaterBody { id: string; kind: WaterKind; centreline: Vec2[]; width: number[] /* per vertex */; polygon: Vec2[]; name?: string }
export interface WaterNode { id: number; x: number; y: number; kind: 'landing' | 'lock' | 'junction' | 'end' }
export interface WaterEdge { id: number; a: number; b: number; pts: Vec2[]; kind: 'river' | 'canal' }
export interface RailNode {
  id: number; x: number; y: number;
  station?: { name: string; terminus: boolean; underground: boolean };
  portal?: boolean; junction?: boolean;
}
export interface RailEdge { id: number; a: number; b: number; pts: Vec2[]; bridge: boolean; tunnel: boolean; lineIds: string[] }
export interface RailLine { id: string; kind: 'mainline' | 'lowlevel'; nodeIds: number[] /* in order, from the centre end (lowlevel: from one end junction to the other) */; lastResort?: true /* lowlevel, k < 1: laid under the relaxed rules (see PORTAL_CROSS_RELAXED) */ }
export type DistrictType = 'centre' | 'tenement' | 'terrace' | 'villa' | 'scheme' | 'estate' | 'industrial' | 'docks' | 'business_park';
export interface District { id: number; name: string; lean: 'business' | 'housing'; type: DistrictType; polygon: Vec2[]; cells: number[] /* raster cell ids */; area: number }
export interface Street { id: string; name: string; word: string; edgeIds: number[]; line: Vec2[] /* oriented outward from centre */; length: number; cls: RoadClass; districtId: number; scale: number /* metres per number per side */; skip13: boolean }
export type BuildingType = 'tenement' | 'terrace' | 'semi' | 'detached' | 'villa' | 'flats' | 'tower' | 'shop' | 'shop_with_flats' | 'office' | 'industrial' | 'warehouse' | 'school' | 'church' | 'station' | 'shopping_centre' | 'car_park' | 'gap_site';
export interface Address { street: string; number?: number; numberTo?: number; name?: string; subUnits?: string[] }
export interface Plot { id: string; streetId: string; side: 1 | -1; s0: number; s1: number /* frontage chainage */; footprint: Vec2[] /* 4 corners */; districtId: number; type: BuildingType; address: Address; dwellings: number; businessUnits: number; seed: number }
export interface OpenSpace { id: string; kind: 'park' | 'cemetery' | 'playing_field'; polygon: Vec2[]; name?: string }
export interface ShoppingArea { id: string; kind: 'hub' | 'high_street' | 'parade'; districtId: number; streetIds: string[]; name: string }
export interface Transfer { id: string; kind: 'station_entrance' | 'landing' | 'footbridge'; roadNode: number; railNode?: number; waterNode?: number }
export interface City { version: number; seed: number; size: number; centre: Vec2; terrain: Terrain; water: WaterBody[]; waterGraph: { nodes: WaterNode[]; edges: WaterEdge[] }; roads: Graph; rail: { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[] }; districts: District[]; streets: Street[]; plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[]; transfers: Transfer[]; stats: { dwellings: number; residents: number; businessUnits: number; plots: number; genMs: number } }
