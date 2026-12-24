import type { Vec2 } from '../core/geom';

/** An eye position on the road graph. */
export interface Viewpoint {
  pos: Vec2;
  /** Eye height above sea level: ground (or bridge deck) + 1.7 m. */
  z: number;
  edgeId: number;
  /** Metres along the edge from node a. */
  s: number;
  /** Radians, datan2(dy, dx) in world coordinates (0 = +x). */
  heading: number;
  /** Standing on open ground off the road (before an entrance no street comes near); `edgeId` and `s` are the way back. */
  open?: true;
}
/** A step the viewer can take. `heading` is the direction to show its arrow in; `to.heading` is the way of travel on arrival. */
export interface Step { to: Viewpoint; heading: number; streetName: string | null }
/** `left` / `right` are the number ranges of the plots on that side (e.g. "1–15"), or null. */
export interface PlaceLabel { street: string | null; left: string | null; right: string | null }

export type Roof = 'flat' | 'pitched' | 'hipped';
/** One building in a scene. `height` is the wall height to the eaves (storeys × storey height); the roof is drawn on top. */
export interface SceneBuilding {
  plotId: string;
  footprint: Vec2[];
  /** Ground at the lowest footprint corner. */
  base: number;
  /** Highest corner − base: the plinth the wall stands on so it neither floats nor sinks. */
  plinth: number;
  height: number;
  storeys: number;
  roof: Roof;
  /** #rrggbb */
  wall: string;
  roofColour: string;
  windows: { perStorey: number };
  /** Doors on the front (footprint edge 0→1), labelled with the house or close number from the plot's address ('' if it has none). */
  doors: { at: Vec2; label: string }[];
  /** Business name on a shop front; at a station entrance, the station's name. */
  sign: string | null;
  /** A station's way in: where its doorway is, the word over it, and (in a scene) the ground at the door. */
  entrance: { at: Vec2; label: 'SUBWAY' | 'RAILWAY'; z?: number } | null;
}
/** `z` is per point: ground, or the deck height on a bridge. */
export interface SceneRoad { pts: Vec2[]; z: number[]; width: number; pavement: number; bridge: boolean; name: string | null }
export interface SceneLine { kind: 'rail' | 'tram'; pts: Vec2[]; z: number[] }
/** `entrance`: an underground station's marker at its door; the building there is what is drawn. */
export interface SceneMarker { kind: 'station' | 'tram_stop' | 'bus_stop' | 'street_sign'; at: Vec2; z: number; text: string; entrance?: true }
export interface SceneWater { id: string /* the WaterBody id */; polygon: Vec2[] /* clipped to the scene square */; level: number }
export interface Scene {
  centre: Vec2;
  radius: number;
  /** Ground heights on a square grid, row-major (y rows): z[j * n + i] is at (x0 + i * step, y0 + j * step). */
  ground: { x0: number; y0: number; step: number; n: number; z: Float32Array };
  buildings: SceneBuilding[];
  roads: SceneRoad[];
  lines: SceneLine[];
  water: SceneWater[];
  markers: SceneMarker[];
}
