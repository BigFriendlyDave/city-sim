export const COLORS = {
  water: '#a9cbe6',
  waterText: '#4a7fa8',
  park: '#c8e0b4',
  land: '#f2efe6',
  outside: '#e4e0d3',
  housing: '#e6d3b8',
  business: '#cfd5df',
  shopping: '#f0c9a6',
  neutral: '#d9d6cc',
  campus: '#cdbfe0',
  campusText: '#5a4880',
  civic: '#e3b5b0',
  tintHousing: [232, 196, 140],
  tintBusiness: [140, 165, 210],
  rail: '#555',
  railTunnel: '#7d7d7d',
  hall: '#c3cbd6',
  yard: '#ded9d0',
  station: '#2f5d8c',
  stationFill: '#ffffff',
  stationText: '#2f5d8c',
  mainFill: '#fff',
  mainCasing: '#c9b48a',
  motorway: '#e8a66b',
  motorwayCasing: '#b9783a',
  localFill: '#fff',
  localCasing: '#d8d0bd',
  footpath: '#a89f8a',
  bridgeCasing: '#6f6350',
} as const;

/** Minimum centreline stroke (px) so thin water stays visible when zoomed out. */
export const WATER_MIN_PX: Record<string, number> = { river: 2.5, tributary: 1.6, canal: 1.8, dock: 0 };

export type RoadClassName = 'motorway' | 'main' | 'local' | 'lane' | 'footpath';

export interface RoadStyle {
  fill: string;
  casing: string;
  /** minimum stroke width in tile pixels */
  minPx: number;
  /** casing extra on each side, in pixels */
  casePx: number;
  /** first tile z at which this class is drawn */
  minZ: number;
}

export const ROAD_STYLE: Record<RoadClassName, RoadStyle> = {
  footpath: { fill: COLORS.footpath, casing: COLORS.footpath, minPx: 0.8, casePx: 0, minZ: 7 },
  lane: { fill: COLORS.localFill, casing: COLORS.localCasing, minPx: 0.8, casePx: 0.5, minZ: 4 },
  local: { fill: COLORS.localFill, casing: COLORS.localCasing, minPx: 1, casePx: 0.6, minZ: 3 },
  main: { fill: COLORS.mainFill, casing: COLORS.mainCasing, minPx: 2, casePx: 0.9, minZ: 0 },
  motorway: { fill: COLORS.motorway, casing: COLORS.motorwayCasing, minPx: 3, casePx: 1, minZ: 0 },
};
/** Draw order, bottom to top. */
export const ROAD_ORDER: RoadClassName[] = ['footpath', 'lane', 'local', 'main', 'motorway'];

/** First z at which tunnels are drawn, surface station markers show, and underground markers and all station names show. */
export const TUNNEL_MIN_Z = 2;
/** The big stations' depots. */
export const DEPOT_MIN_Z = 1, DEPOT_NAME_MIN_Z = 4;
export const STATION_MIN_Z = 3;
export const UNDERGROUND_MIN_Z = 5;
export const STATION_NAME_MIN_Z = 5;
/** Station marker radius and the pick radius around it (screen px); a portal tick's half-length (px). */
export const STATION_R_PX = 4.5;
/** Radius of the ring round the selected station (screen px). */
export const SELECT_R_PX = 10;
export const STATION_PICK_PX = 8;
/** Tram stop markers are drawn, and tram stops picked, from this tile zoom. */
export const TRAM_STOP_MIN_Z = 3;
/** Bus lines and stops are drawn, and bus stops picked, from this tile zoom. */
export const BUS_MIN_Z = 5;
/** Bus lines: one plain line per road however many routes share it; stops are white circles with a ring, in screen px. */
export const BUS_LINE_W = 2, BUS_STOP_R = 2.5, BUS_STOP_RING = 1.5;
/** Tram lines: width and the step between routes drawn side by side on a shared street, in screen px. */
export const TRAM_TRACK_W = 3;
export const TRAM_SIDE_PX = 4;
/** Tram stop marker: a white square of this side, with a dark border. */
export const TRAM_STOP_PX = 6;
export const TRAM_STOP_BORDER = 1.5;
export const TRAM_STOP_EDGE = '#333333';
export const PORTAL_TICK_PX = 6;

/** Plot footprints are drawn from this z. */
export const FOOTPRINT_MIN_Z = 5;
/** Last z at which district tints show (they fade out as footprints appear at FOOTPRINT_MIN_Z). */
export const TINT_FADE_Z = 5;
export const NEUTRAL_TYPES = new Set(['gap_site', 'car_park']);
/** University buildings and halls: drawn in COLORS.campus. */
export const CAMPUS_TYPES = new Set(['university', 'halls']);
/** Large employers (hospital, council, police, fire, depots) and stations' own entrance buildings: drawn in COLORS.civic. */
export const CIVIC_TYPES = new Set(['hospital', 'council', 'police', 'fire_station', 'bus_depot', 'rail_depot', 'underground_entrance']);
export const SHOP_TYPES = new Set(['shop', 'shop_with_flats', 'shopping_centre']);
