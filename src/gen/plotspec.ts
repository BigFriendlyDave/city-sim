import type { Vec2 } from '../core/geom';
import type { RoadGraph } from './roadgraph';
import type { Line } from './plotgeom';
import type {
  BuildingType, District, DistrictType, OpenSpace, Plot, RailNode, RoadClass, ShoppingArea, Street, Terrain, University, WaterBody,
} from '../model/types';

// Tables, constants and shared types for plot placement.

/** Everything buildPlots reads. `streets` must already be named (nameStreets) and `districts` named. */
export interface PlotCtx {
  size: number;
  terrain: Terrain;
  roads: RoadGraph;
  streets: Street[];
  districts: District[];
  districtAt(x: number, y: number): number;
  isWater(x: number, y: number): boolean;
  corridor(x: number, y: number): boolean;
  rail: { nodes: RailNode[] };
  /** The city's name (names the first hospital); optional so callers without one still work. */
  cityName?: string;
  /** Water bodies; the named north-west tributary gets a riverside park. Optional so callers without water still work. */
  water?: WaterBody[];
  centre: Vec2;
  /** Rotation of the centre street grid (placeCentre's gridAngle). */
  gridAngle: number;
  /** Universities and their cores (names stage); placeCampuses builds their campuses. */
  universities: University[];
}

export interface PlotResult { plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[] }

// ---------------------------------------------------------------- constants

export const TAU = 6.283185307179586;
/** Footprint raster for water / rail / open-space tests (m). */
export const RCELL = 5;
/** Park-growing raster (m) and ray step. */
export const PCELL = 8;
export const PARK_RAYS = 32;
export const PARK_STEP = 6;
export const PARK_MARGIN = 6;
/** Parks keep this far from a station node, leaving room for its building (m). */
export const STATION_FORECOURT = 60;
export const PARK_MIN_AREA = 20000;
export const PARK_TRIES = 18;
/** No plot footprint comes this close (m) to the riverside-park tributary's centreline. */
export const RIVER_CLEAR = 40;
/** Id of the water body that gets the riverside park and the plot keep-out. */
export const RIVER_PARK_BODY = 'tributary-city';
/** Riverside park: half-span (m) of the line read for the local heading; offset (m) past the bank at which the district is judged; march step (m) outward from the bank. */
export const RIVER_PARK_HEADING_SPAN = 6;
export const RIVER_PARK_BANK_OFFSET = 4;
export const RIVER_PARK_MARCH_STEP = 8;
/** A strip point closer than this fraction of its offset to the centreline has folded over a bend. */
export const RIVER_PARK_FOLD = 0.85;
/** Spatial frequencies (rad/m) of the two sine harmonics that perturb the strip width. */
export const RIVER_PARK_FREQ: [number, number] = [0.0032, 0.0075];
/** Riverside park: sampling step along the tributary (m), and how far from each bank the strip reaches (m). */
export const RIVER_PARK_STEP = 25;
export const RIVER_PARK_EXTENT: [number, number] = [60, 150];
/**
 * Shortest run of the strip kept as a park (m of tributary): a winding tributary's strip breaks at its bends, so
 * runs are kept down to 200 m (300 until version 3); a run must still reach PARK_MIN_AREA.
 */
export const RIVER_PARK_MIN_RUN = 200;
/** A strip clipped narrower than this (m) by other water, rail or a bend is dropped there. */
export const RIVER_PARK_MIN_EXTENT = 15;
/** A plot of a lesser street keeps this far from a junction (m), plus a hair. */
export const CORNER_R = 15.5;
/** Gap kept beside a bridge (m). */
export const ABUTMENT = 15;
export const MAX_SLOPE = 0.22;
/** Narrowest frontage gap the infill pass tries to fill (m). */
export const MIN_GAP = 5;
/** Longer gaps are blocked ground (back yards, parks), not slivers: the first pass already tried them. */
export const MAX_GAP = 50;
export const GRID_CELL = 24;

export const CLS_RANK: Record<RoadClass, number> = { motorway: 0, main: 1, local: 2, lane: 3, footpath: 4 };

export interface Spec { w: [number, number]; d: [number, number]; sb: [number, number]; gap: [number, number] }
export const SPEC: Record<BuildingType, Spec> = {
  tenement: { w: [14, 18], d: [18, 22], sb: [1.5, 3], gap: [0, 0] },
  terrace: { w: [5, 6.5], d: [20, 30], sb: [3, 5], gap: [0, 0] },
  semi: { w: [8, 10], d: [24, 32], sb: [6, 9], gap: [0, 0] },
  detached: { w: [14, 20], d: [26, 36], sb: [6, 10], gap: [2, 4] },
  villa: { w: [25, 40], d: [40, 60], sb: [8, 12], gap: [3, 8] },
  flats: { w: [25, 40], d: [22, 32], sb: [5, 8], gap: [4, 10] },
  tower: { w: [35, 45], d: [30, 40], sb: [20, 20], gap: [10, 20] },
  shop: { w: [6, 9], d: [15, 25], sb: [1.5, 2.5], gap: [0, 0] },
  shop_with_flats: { w: [6, 9], d: [16, 24], sb: [1.5, 2.5], gap: [0, 0] },
  office: { w: [20, 45], d: [25, 40], sb: [3, 6], gap: [0, 4] },
  industrial: { w: [40, 80], d: [50, 80], sb: [6, 10], gap: [4, 12] },
  warehouse: { w: [60, 110], d: [40, 70], sb: [6, 10], gap: [4, 12] },
  school: { w: [40, 60], d: [40, 60], sb: [6, 10], gap: [0, 0] },
  church: { w: [16, 26], d: [30, 40], sb: [5, 8], gap: [0, 0] },
  station: { w: [26, 36], d: [16, 22], sb: [4, 6], gap: [0, 0] },
  shopping_centre: { w: [60, 60], d: [60, 60], sb: [0, 0], gap: [0, 0] },
  car_park: { w: [20, 40], d: [28, 40], sb: [3, 5], gap: [0, 6] },
  gap_site: { w: [8, 20], d: [14, 24], sb: [2, 4], gap: [0, 0] },
  // Campus buildings (plotcampus): departments, union and sports centre; the main building and library pass their own dims.
  university: { w: [30, 55], d: [30, 50], sb: [6, 12], gap: [0, 0] },
  halls: { w: [30, 50], d: [20, 30], sb: [5, 10], gap: [0, 0] },
  // Large employers (placeEmployers); secondary schools are `school` plots placed with ACADEMY dims.
  hospital: { w: [90, 140], d: [80, 120], sb: [3, 5], gap: [0, 0] },
  council: { w: [30, 50], d: [25, 40], sb: [3, 5], gap: [0, 0] },
  police: { w: [25, 35], d: [20, 30], sb: [3, 5], gap: [0, 0] },
  fire_station: { w: [25, 35], d: [25, 35], sb: [3, 5], gap: [0, 0] },
  bus_depot: { w: [80, 120], d: [60, 90], sb: [3, 5], gap: [0, 0] },
  rail_depot: { w: [100, 160], d: [40, 60], sb: [3, 5], gap: [0, 0] },
  // A station's own street entrance (entrances stage), one storey.
  underground_entrance: { w: [10, 14], d: [8, 12], sb: [1.5, 3], gap: [0, 0] },
};
/** Scheme and estate interiors are sparse: allow deeper plots there. */
export const DEEP: Partial<Record<DistrictType, number>> = { scheme: 1.5, estate: 1.5 };

export type Profile = [BuildingType, number][];
export const PROFILE: Record<DistrictType, Profile> = {
  centre: [['office', 58], ['shop', 20], ['car_park', 6], ['shop_with_flats', 8], ['tenement', 8]],
  tenement: [['tenement', 86], ['shop_with_flats', 4], ['flats', 3], ['terrace', 3], ['gap_site', 2], ['office', 2]],
  terrace: [['terrace', 82], ['semi', 5], ['tenement', 5], ['flats', 3], ['detached', 3], ['gap_site', 2]],
  villa: [['villa', 50], ['detached', 34], ['semi', 9], ['flats', 5], ['gap_site', 2]],
  scheme: [['flats', 34], ['tower', 8], ['terrace', 40], ['semi', 15], ['gap_site', 3]],
  estate: [['semi', 60], ['detached', 28], ['terrace', 8], ['flats', 3], ['gap_site', 1]],
  industrial: [['industrial', 55], ['warehouse', 30], ['office', 10], ['gap_site', 5]],
  docks: [['warehouse', 55], ['industrial', 30], ['office', 10], ['gap_site', 5]],
  business_park: [['office', 70], ['warehouse', 15], ['industrial', 10], ['car_park', 5]],
};
export const HOUSING: ReadonlySet<DistrictType> = new Set<DistrictType>(['tenement', 'terrace', 'villa', 'scheme', 'estate']);
export const HIGH_STREET: Profile = [['shop_with_flats', 60], ['shop', 30], ['office', 5], ['gap_site', 5]];
export const HUB: Profile = [['shop', 55], ['shop_with_flats', 30], ['office', 15]];
export const PARADE: Profile = [['shop', 70], ['office', 20], ['car_park', 10]];

/** Main-road frontage in housing districts: 25% of the district's weight moves to mixed use. */
function mainProfile(p: Profile): Profile {
  const out: Profile = p.map(([t, w]) => [t, w * 0.75] as [BuildingType, number]);
  const total = p.reduce((a, [, w]) => a + w, 0);
  out.push(['shop_with_flats', total * 0.12], ['office', total * 0.08], ['flats', total * 0.05]);
  return out;
}
export const MAIN_PROFILE: Partial<Record<DistrictType, Profile>> = {};
for (const t of Object.keys(PROFILE) as DistrictType[]) if (HOUSING.has(t)) MAIN_PROFILE[t] = mainProfile(PROFILE[t]);

/** Estimated dwellings per km2 of district (calibrated on full-size seed 1 with tenement 8, flats 14, tower 70, villa 2, others 1 per plot), for the school count. */
export const DENSITY: Record<DistrictType, number> = {
  centre: 1000, tenement: 6700, terrace: 3500, villa: 700, scheme: 2600, estate: 500,
  industrial: 0, docks: 0, business_park: 0,
};
export const DWELLINGS_PER_SCHOOL = 2500;
/** Secondary school (academy) and City Chambers footprints (m). */
export const ACADEMY = { w: [70, 90], d: [60, 80], sb: [6, 10] } as const;
export const CHAMBERS = { w: [60, 60], d: [50, 50], sb: [5, 8] } as const;

// ---------------------------------------------------------------- per-street state

/** A junction on a street: chainage, position, and whether another street there outranks this one. */
export interface Node { s: number; x: number; y: number; out: boolean }
/** A stretch of a street whose frontage uses another profile (hub street, high street, parade). */
export interface Over { a: number; b: number; profile: Profile; area: string; district: number }
export interface SInfo {
  st: Street;
  /** Importance rank (0 = first processed). */
  order: number;
  line: Line;
  /** Carriageway width (m). */
  w: number;
  nodes: Node[];
  /** Merged forbidden chainage intervals (corners, dead ends, bridges). */
  forbid: [number, number][];
  over: Over[];
}

/** Frontage profile for a district type; main-road frontage in housing districts is more mixed. */
export function profileFor(dt: DistrictType, main: boolean): Profile {
  return (main && MAIN_PROFILE[dt]) || PROFILE[dt];
}
