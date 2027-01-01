import type { Vec2 } from '../core/geom';

export const GENERATOR_VERSION = 14;

// ---- River courses (laid out by gen/courses.ts) ----
export type Edge = 0 | 1 | 2 | 3; // 0 top (y=0), 1 right, 2 bottom, 3 left
export type CourseKind = 'glasgow' | 'pittsburgh';
export interface Course {
  id: 'river' | 'river-b' | 'tributary-city' | 'tributary-far';
  /** Upstream -> downstream, ~50 m spacing, smooth. */
  pts: Vec2[];
  /** Valley floor half-width (m). */
  halfWidth: number;
  /**
   * River width multiplier: 1 for 'river' and the tributaries (which keep their own stage-1 width profile),
   * PITT_UPSTREAM_WIDTH (gen/courses.ts) for 'river-b'. In a Pittsburgh-like city 'river' above `river-b.joinS` is upstream
   * river A and takes PITT_UPSTREAM_WIDTH too; the router applies that from the chainage.
   */
  widthScale: number;
  /** Chainage on 'river' where this course joins it. */
  joinS?: number;
}
export interface Courses {
  kind: CourseKind;
  size: number;
  /** 'river' first. */
  courses: Course[];
  /** One per upstream river ('river' first). */
  entry: { p: Vec2; edge: Edge }[];
  exit: { p: Vec2; edge: Edge };
  /** Pittsburgh-like only. */
  confluence?: Vec2;
  /** Nominal centre point on the city bank. */
  anchor: Vec2;
  /** +1: city bank on the left of the downstream tangent (screen y-down: left = rotate tangent -90 deg). */
  cityNormalSign: 1 | -1;
  /** Total floor fall along 'river', 15-25 m. */
  fall: number;
  /** Layout tries used (Pittsburgh wedge retry, then the Glasgow-like fallback). */
  attempts: number;
}

export interface Terrain {
  size: number;
  cell: number;
  w: number;
  h: number;
  /** row-major, metres */
  height: Float32Array;
  /** River courses the valleys are carved along. */
  courses: Courses;
  /** Valley floor level along each course, by course id (read with floorLevelAt). */
  floors: Partial<Record<Course['id'], ValleyFloor>>;
  /** exposed for tests only */
  debug?: { drumlins: { x: number; y: number; len: number; wid: number; angle: number }[] };
}
/** Floor level along a course, per course vertex (linear between vertices): chainage and level. */
export interface ValleyFloor { id: Course['id']; s: number[]; level: number[] }
export type RoadClass = 'motorway' | 'main' | 'local' | 'lane' | 'footpath';
export interface GNode { id: number; x: number; y: number }
export interface GEdge { /** A path laid out for the map to the stairs of this station (a rail node). */ to?: number; id: number; a: number; b: number; pts: Vec2[] /* includes endpoints */; cls: RoadClass; width: number; bridge: boolean; streetId?: string; /** A path laid out for the map whose start is at the kerb of another road, part of the way along that: which, and how far along. */ meets?: { edge: number; s: number }; /** Inside a station laid out for the map (street/termini.ts): its name, and the height of the floor at each point (m). */ within?: { name: string; level: number[] } }
export interface Graph { nodes: GNode[]; edges: GEdge[] }
export type WaterKind = 'river' | 'tributary' | 'canal' | 'dock';
export interface WaterBody { id: string; kind: WaterKind; centreline: Vec2[]; width: number[] /* per vertex */; polygon: Vec2[]; name?: string; level?: number[] /* water level (m) per centreline vertex, non-increasing downstream; river bodies */; nameUpstream?: string /* Pittsburgh-like 'river': the name of river A above splitS */; splitS?: number /* chainage of the confluence on this centreline */ }
export interface WaterNode { id: number; x: number; y: number; kind: 'landing' | 'lock' | 'junction' | 'end' }
export interface WaterEdge { id: number; a: number; b: number; pts: Vec2[]; kind: 'river' | 'canal' }
/** A strip of ground made level across, from height za at a to zb at b, wa to wb metres each way; `square` ends, or round. */
/**
 * How a railway edge comes down from a raised station: what is `at` + `dir` * s metres from the platforms' end, `s` metres along the edge, is
 * level with the station for `flat` metres, and then comes down to the ground over `long`.
 */
export interface Rise { edge: number; at: number; dir: 1 | -1; flat: number; long: number }
export interface Grade { a: Vec2; b: Vec2; za: number; zb: number; wa: number; wb: number; square?: true }
/**
 * Where trains are kept, beside a pair of tracks that leads to a big station (street/depots.ts). In its own directions: `along` the
 * sidings, away from the station, and across them away from the railway, `side` of `along`; `at` is on the railway about where its
 * lead leaves it. Heights are the rails' foot: `z` per point of each track, and `rise` for each metre along the level part, `base` at 0.
 */
export interface Depot {
  name: string; edge: number; cross: [number, number] /* the crossover beside it, metres along the edge */;
  at: Vec2; along: Vec2; side: 1 | -1; base: number; rise: number; wide: number /* how far across its fence is */;
  tracks: { pts: Vec2[]; z: number[]; y: number }[]; shed: { y0: number; y1: number } /* what is between these is under its roof */; plan: { yard: Vec2[]; shed: Vec2[] } /* for the map */;
}
/** A stair at the back of a platform (by its place in the station's list), below the street: how far along the platform its landing starts, and whether it goes down towards the first end (1) or the last (0); where that is, on the middle of the line; the way down and the way out from the line; the heights of its top and its foot, and how long the steps are. */
export interface Stair { platform: number; s: number; end: 0 | 1; at: Vec2; along: Vec2; out: Vec2; top: number; foot: number; run: number }
export interface RailNode {
  /** A station that lies below the street, as laid out for the map (street/sunken.ts): how deep, and how each of its lines goes down to it. */
  down?: { deep: number; dips: { edge: number; dip: { from: number; to: number; deep: number; up: number; down: number; bank: number; station?: number; tight?: number } }[]; stairs: Stair[]; /** Footpaths that go over its lines on bridges. */ paths?: number[]; /** Bridges drawn longer than they are, and how much of which streets lies on them. */ spans?: { edge: number; pts: Vec2[]; on: { edge: number; start: number; end: number }[] }[] };
  id: number; x: number; y: number;
  station?: { name: string; terminus: boolean; underground: boolean };
  portal?: boolean; junction?: boolean;
  /** A station whose lines all end there, as laid out for the map (street/termini.ts): which way its tracks run, and the pairs of them from the left, each one's edge and the end that it leaves by. The node is its middle. */
  hall?: { along: Vec2; side: 1 | -1 /* of its middle that the street is on, + to the right of `along` on the map */; plan: Vec2[][] /* the building's parts, for the map */; gate: Vec2 /* the foot of the slope to its doors */; way: Vec2[] /* how a walk to where the station was goes on, up to the gate */; lanes: { edge: number; end: 1 | -1 }[]; grades?: Grade[] /* how the ground is levelled for it, on a slope, and for its depots */; depots?: Depot[]; up?: { stairs: 1 | -1 /* which way along it the stairs from its entrance go */; far: number /* how far along it that building reaches */; z: number; rises: Rise[] } /* raised over the streets: the height that its tracks are laid from, and how each line comes down */ };
}
export interface RailEdge { id: number; a: number; b: number; pts: Vec2[]; bridge: boolean; tunnel: boolean; lineIds: string[] }
export interface RailLine { id: string; kind: 'mainline' | 'lowlevel'; nodeIds: number[] /* in order, from the centre end (lowlevel: from one end junction to the other) */; lastResort?: true /* lowlevel, k < 1: laid under the relaxed rules (see PORTAL_CROSS_RELAXED) */ }
export type DistrictType = 'centre' | 'tenement' | 'terrace' | 'villa' | 'scheme' | 'estate' | 'industrial' | 'docks' | 'business_park';
export interface District { id: number; name: string; lean: 'business' | 'housing'; type: DistrictType; polygon: Vec2[]; cells: number[] /* raster cell ids */; area: number }
export interface Street { id: string; name: string; word: string; edgeIds: number[]; line: Vec2[] /* oriented outward from centre */; length: number; cls: RoadClass; districtId: number; scale: number /* metres per number per side */; skip13: boolean }
export type BuildingType = 'tenement' | 'terrace' | 'semi' | 'detached' | 'villa' | 'flats' | 'tower' | 'shop' | 'shop_with_flats' | 'office' | 'industrial' | 'warehouse' | 'school' | 'church' | 'station' | 'shopping_centre' | 'car_park' | 'gap_site' | 'university' | 'halls' | 'hospital' | 'council' | 'police' | 'fire_station' | 'bus_depot' | 'rail_depot' | 'underground_entrance';
export interface Address { street: string; number?: number; numberTo?: number; name?: string; subUnits?: string[] }
export interface Plot { id: string; streetId: string; side: 1 | -1; s0: number; s1: number /* frontage chainage */; footprint: Vec2[] /* 4 corners */; districtId: number; type: BuildingType; address: Address; dwellings: number; businessUnits: number; seed: number; campus?: Campus; entrance?: Entrance }
/** The street entrance a plot holds for an underground station: its stop ('u3', or 'r82' for a low-level rail node) and door. */
export interface Entrance { stop: string; line: 'subway' | 'rail'; door: Vec2 }
/** What a workplace is, for the map and for staffing. */
export type WorkKind = 'shop' | 'office' | 'industrial' | 'warehouse' | 'shopping' | 'station' | 'school' | 'church' | 'university' | 'hospital' | 'council' | 'police' | 'fire' | 'depot';
/** A named workplace: one per business unit, and one for every school, church and campus building. `size` is the expected staff before they are scaled to the people who live here. */
export interface Business { id: string /* `${plotId}#${unit}` */; plotId: string; unit: number; name: string; trade: string; kind: WorkKind; size: number }
export interface OpenSpace { id: string; kind: 'park' | 'cemetery' | 'playing_field'; polygon: Vec2[]; name?: string }
export interface ShoppingArea { id: string; kind: 'hub' | 'high_street' | 'parade'; districtId: number; streetIds: string[]; name: string }
export interface Transfer { id: string; kind: 'station_entrance' | 'landing' | 'footbridge'; roadNode: number; railNode?: number; waterNode?: number }
export type TransitMode = 'rail' | 'underground' | 'tram' | 'bus';
/** A place to board: rail stops are `r<railNodeId>`, underground stops `u<n>`. `entrance` is a road node id. */
export interface TransitStop { id: string; name: string; at: Vec2; entrance: number; routeIds: string[] /* sorted */; railNode?: number }
/**
 * A service: rail routes keep their line id (L1, LL1), underground routes are U1.. . A loop does not repeat its first
 * stop in stopIds; its track ends back at stop 0. minutes[i] is the ride from stop i to i+1 (a loop's last entry
 * closes it), so it has stopIds.length - 1 entries, or stopIds.length for a loop. headway is in minutes.
 */
export interface TransitRoute { id: string; mode: TransitMode; name: string; colour: string; stopIds: string[]; loop: boolean; headway: number; track: Vec2[]; minutes: number[] }
/** A walk between two stops' entrances along the road graph (a < b). */
export interface Interchange { a: string; b: string; metres: number; minutes: number }
export interface TransitNetwork { routes: TransitRoute[]; stops: TransitStop[]; interchanges: Interchange[] }
/** What a campus building is for. */
export type CampusUse = 'main' | 'department' | 'library' | 'union' | 'sports' | 'halls';
/** A university building: its university, use, the subjects taught there (main and department only, else []) and its beds (halls only, else 0). */
export interface Campus { universityId: string; use: CampusUse; departments: string[]; beds: number }
/** A university: 'U1' the old one (named after the city), 'U2' the merged one (a regional name). cores[0] is the main core. */
export interface University { id: string; name: string; kind: 'old' | 'merged'; cores: { name: string; at: Vec2; node: number /* road node id */ }[] }
export interface City { version: number; seed: number; name: string; size: number; centre: Vec2; terrain: Terrain; water: WaterBody[]; waterGraph: { nodes: WaterNode[]; edges: WaterEdge[] }; roads: Graph; rail: { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[]; /** Laid out for the map: the stations below the street say so themselves. */ sunk?: true }; generated?: { edges: RailEdge[] } /* the railway as generated, where `rail` is as laid out for the map */; districts: District[]; streets: Street[]; plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[]; transfers: Transfer[]; universities: University[]; businesses: Business[] /* sorted by id */; transit: TransitNetwork | null /* null until the transit stage has run */; stats: { dwellings: number; residents: number; businessUnits: number; plots: number; genMs: number } }
