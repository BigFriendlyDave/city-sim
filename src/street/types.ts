import type { Ends } from './offset';
import type { BBox, Vec2 } from '../core/geom';
import type { Depot, RoadClass, Stair } from '../model/types';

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
/** `path`: on a footpath without a street. */
export interface PlaceLabel { street: string | null; left: string | null; right: string | null; path: boolean }

export type Roof = 'flat' | 'pitched' | 'hipped';
/** One building in a scene. `height` is the wall height to the eaves (storeys × storey height); the roof is drawn on top. */
export interface SceneBuilding {
  plotId: string;
  footprint: Vec2[];
  /** Ground at the lowest footprint corner. */
  base: number;
  /** Floor − base: the walls run down this far below the floor, so they never float. */
  plinth: number;
  height: number;
  storeys: number;
  roof: Roof;
  /** #rrggbb */
  wall: string;
  roofColour: string;
  /** What the walls and the roof are made of. */
  surface: 'brick' | 'stone' | 'render' | 'metal';
  roofSurface: 'slate' | 'tile' | 'flat';
  /** #rrggbb, of its front doors. */
  doorColour: string;
  /** `perStorey` windows on the front, `spacing` metres apart along any wall; both 0 for blank walls. */
  windows: { perStorey: number; spacing: number };
  /** Doors on the front (footprint edge 0→1), labelled with the house or close number from the plot's address ('' if it has
   * none). `z` is the drawn ground at the door. */
  doors: { at: Vec2; label: string; z: number }[];
  /** The one door is a large loading door (warehouses). */
  loading: boolean;
  steps: SceneSteps[];
  /** Business name on a shop front; at a station entrance, the station's name. */
  sign: string | null;
  /** The front of a shop, with `sign` on its name board. */
  shop: ShopFront | null;
  /** The outside of a shopping centre, whose name is `sign`. */
  centre: Centre | null;
  office: Office | null;
  /** A station's way in: where its doorway is, the word over it, and (in a scene) the ground at the door. */
  /** Open doorways where a footpath runs through it: on wall `wall` (footprint edge), facing `out`, the drawn ground at `z`. */
  passages?: { at: Vec2; wall: number; out: Vec2; z: number }[];
  entrance: { at: Vec2; label: 'SUBWAY' | 'RAILWAY'; z?: number } | null;
}
/**
 * A shop's front on the ground floor: display windows between `from` and `to` (metres along footprint edge 0→1), its
 * door in the middle of the edge at `door`, in one `paint` with lettering in `ink`. `flat` is the door to the flats above,
 * beside it, and the drawn ground there. `turn` (0-3) picks how its display is laid out, `awning` is its stripes' second colour, and
 * `hangs` is what is fixed at the end of the front away from the flats' door.
 */
export interface ShopFront { trade: string; paint: string; ink: string; serif: boolean; from: number; to: number; door: number; flat: { at: Vec2; z: number } | null; turn: number; awning: string | null; hangs: 'pole' | 'cross' | null }
/** A stretch of a wall from `a` to `b`, facing `n`, with the lowest (`foot`) and highest (`floor`) drawn ground along it. */
export interface Stretch { a: Vec2; b: Vec2; n: Vec2; foot: number; floor: number }
/**
 * A shopping centre: its entrances, its shops' windows (two for a shop round a corner), and the paving round it, one strip a side: rows of `along` points
 * from the wall outwards, with the drawn ground at each.
 */
export interface Centre {
  accent: string;
  ways: Stretch[];
  units: (Stretch & Pick<ShopFront, 'trade' | 'paint' | 'ink' | 'serif' | 'turn'> & { name: string })[];
  paving: { along: number; pts: Vec2[]; z: number[] }[];
}
/**
 * An office's front, in metres along footprint edge 0→1: how its walls are glazed, its entrance with `label` over it (the
 * number, and the building's name if it has one), the plate that lists its firms, and the fronts of those that serve the
 * public, each with its own floor, the lowest ground under it and maybe a door.
 */
export interface Office {
  glazing: 'single' | 'bands' | 'grid';
  paint: string; ink: string; label: string;
  firms: { name: string; trade: string }[];
  way: { from: number; to: number; foot: number };
  plate: { from: number; to: number };
  fronts: (Pick<ShopFront, 'trade' | 'paint' | 'ink' | 'serif' | 'turn' | 'from' | 'to'> & { name: string; foot: number; floor: number; door: boolean })[];
}
/**
 * Steps from the floor out of a door: `count` treads, the first level with the floor and each next one `rise` lower and
 * `tread` further out. `at` is the door, `z` the drawn ground there.
 */
export interface SceneSteps { at: Vec2; z: number; width: number; count: number; rise: number; tread: number }
/**
 * `z` is per point: ground, or the deck of a bridge. `edgeZ` is the drawn ground at both edges of the carriageway
 * (null on a bridge) and `kerbZ` at the pavement's outer edge (null on a bridge or without a pavement). Left is +normal.
 */
export interface SceneRoad {
  /** The road it is part of. */
  edge?: number;
  pts: Vec2[]; z: number[]; width: number; pavement: number; cls: RoadClass; bridge: boolean; name: string | null;
  edgeZ: { left: number[]; right: number[] } | null;
  kerbZ: { left: number[]; right: number[] } | null;
  /** Where it runs on as another road at its first or last point: the mitre the two share (see offset.ts). */
  ends?: Ends;
  /** A bridge that is longer than its road: its line and heights. */
  span?: { pts: Vec2[]; z: number[] };
}
/**
 * A railway or a tram street's pair of tracks. `z` is per point, the height its bed or the road there is drawn from, and
 * `sides` the same `RAIL_FOOT` or `TRAM_REACH` metres to the left (+normal) and right. `from` is how far along the whole
 * line it starts, and `route` which: a tram route's id, or a railway edge's. `held` is how far along the whole railway edge its
 * wires are held up, and `hung` where that is from a big station's arch.
 */
export interface SceneLine { kind: 'rail' | 'tram'; pts: Vec2[]; z: number[]; sides?: { left: number[]; right: number[] }; from?: number; bridge?: true; route?: string; held?: number[]; hung?: number[]; cross?: [number, number][] /* where its two tracks are joined, as `held` is measured */; wide?: number[] /* how much further out than elsewhere its tracks are, per point: round an island platform */; laid?: [number, number] /* there is track from here to there only, as `held` is measured */ }
/** `post`: where its post stands on the pavement, when `at` is in the road; `entrance`: an underground station's marker at its door; the building there is what is drawn. */
/** `below`: a station below the street, whose name is on a post at the top of its stairs. */
export interface SceneMarker { kind: 'station' | 'tram_stop' | 'bus_stop' | 'street_sign'; at: Vec2; z: number; text: string; entrance?: true; below?: true; island?: Vec2 /* on an island platform, which goes this way */; post?: { at: Vec2; z: number } }
export interface SceneWater { id: string /* the WaterBody id */; polygon: Vec2[] /* clipped to the scene square */; level: number }
/** A tree at `at` on ground `z`, `height` m to the top of its crown, in one of three greens. */
export interface SceneTree { at: Vec2; z: number; height: number; tone: 0 | 1 | 2 }
/** A run of garden hedge or wall in front of a house, beside a gate or cut off by what it may not stand on. `z` is per point. */
export interface SceneFence { plotId: string; kind: 'hedge' | 'wall'; pts: Vec2[]; z: number[] }
/** A street lamp at `at`, its arm reaching towards `toRoad` (a unit vector). `z` is the drawn pavement. */
export interface SceneLamp { at: Vec2; z: number; toRoad: Vec2; tall: boolean }
/** A park bench or a litter bin on the drawn ground or pavement at `z`, facing a path or the road (a unit vector). */
export interface SceneThing { at: Vec2; z: number; facing: Vec2 }
/**
 * A parked car: its middle, on the drawn road at `z`, facing `along` (a unit vector). The road climbs `rise` per metre
 * that way, and `lean` per metre to the car's right.
 */
export interface SceneCar { id: string; at: Vec2; z: number; along: Vec2; rise: number; lean: number; shape: 'hatch' | 'saloon' | 'estate' | 'van'; colour: string }
/**
 * A station platform beside the stretch `pts` of the track, on its left (`side` 1) or its right. Per point, `z` is the
 * line's own height and `foot` the lowest ground under the platform. `board`: which of its points the name stands at, if not
 * half way along, and how far in from the back (m). `node` is its station on the railway, and `number` its own there, from 1.
 */
/**
 * A stretch of the wall round a station below the street: its line, the way out from the pit, its foot and its top at each point, and how
 * wide the grass along the top is, with the ground's height at its far side; none of that `under` a bridge.
 */
export interface PitWall { pts: Vec2[]; out: Vec2[]; foot: number[]; top: number[]; under: boolean; verge: { wide: number; z: number }[] }
/** A roof over part of a platform below the street: the line of the track beside it, and the platform's height there. */
export interface Awning { pts: Vec2[]; z: number[]; side: 1 | -1 }
/** `to`: its back is this far from the line, up against a wall. */
export interface ScenePlatform { to?: number; island?: true /* one half of a platform between the tracks, back to back with the other */; name: string; pts: Vec2[]; z: number[]; foot: number[]; side: 1 | -1; board?: { at: number; back: number }; node?: number; number?: number }
/**
 * The building of a station whose lines all end there (street/hall.ts), in its own directions: x along the tracks (`along`)
 * and y across them (to the right of it on the map), from its middle `at`. `side` is where the street is, `half` how far out
 * the platforms reach. `floor` is the height of the floor inside the doors, `top` of the highest platform, `foot` below all
 * the ground there and `ramp` the ground where the slope to the doors starts. `floors` join the platforms, z0 at x0 to z1 at x1. `up`: it is raised over the streets, with an entrance building beside it.
 */
/**
 * The entrance of a raised station, against its wall on the street side: `deep` across, and along it from `end` * -`half`, past the
 * doors in the middle, to `end` * `far`. The stairs start at `from` and go up `steps` of `rise` by `tread` from `floor` to the platforms, with a
 * landing of `landing` after `rest` of them; their top is at `top`, and the way on to the platform at `way`.
 */
export interface SceneEntrance { end: 1 | -1; deep: number; half: number; floor: number; from: number; steps: number; rest: number; rise: number; tread: number; landing: number; top: number; way: number; far: number }
export interface SceneHall { name: string; node: number; at: Vec2; along: Vec2; side: 1 | -1; half: number; floor: number; top: number; foot: number; ramp: number; floors: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }[]; up?: SceneEntrance }
/**
 * The deck of a raised station and of the viaducts to it: its pieces by their two sides, the walls that hold it up, and the
 * parapets with the way out from each. `z` is the height that the tracks are laid from. `box` is round it all.
 */
export interface SceneDeck { box: BBox; slabs: { left: Vec2[]; right: Vec2[]; z: number[] }[]; walls: { pts: Vec2[]; foot: number[]; top: number[] }[]; parapets: { pts: Vec2[]; out: Vec2[]; z: number[] }[]; names: SceneOverName[] }
/**
 * A raised station's name on the side of its deck over a street, facing `out`: `z` is the height of the deck at its middle, and `slope` how
 * that rises towards the right of who reads it. The `arrow` points to the entrance: to the left (-2), ahead and to the left, ahead (0), and so on.
 */
export interface SceneOverName { name: string; at: Vec2; out: Vec2; z: number; slope: number; arrow: -2 | -1 | 0 | 1 | 2 }
/**
 * One stair of a footbridge: on the left of its line (`side` 1) or the right, going down along it (`dir` 1) or back. Across it is from `y0` to
 * `y1`, away from the line. From the walkway's side `steps` of `rise` by `tread` go down to `foot`, the platform's height, with a landing of
 * `landing` before the last `rest`; that takes `run`, and the floor goes on from there to `till`. Its last `turn` metres are open to the
 * platform, whose back is at `inner`. `low` is below all the ground there (m). `ground`: it goes down to the ground, short of the platform's end.
 */
export interface SceneFlight { side: 1 | -1; dir: 1 | -1; y0: number; y1: number; foot: number; steps: number; rest: number; rise: number; tread: number; landing: number; run: number; till: number; turn: number; inner: Vec2[]; low: number; ground?: true }
/** A footbridge over the line at `at`, which goes `along` there: its walkway is `half` to each side of that, with its floor at `deck`. */
export interface SceneFootbridge { node: number; at: Vec2; along: Vec2; half: number; deck: number; flights: SceneFlight[] }
/** Poles that hold the tram wires up over the road, whose middle there is `mid`, at `z`; `left` is a unit vector across it. */
export interface SceneSpan { mid: Vec2; z: number; left: Vec2; poles: { at: Vec2; z: number }[] }
/** A mast by the railway, on what is at `z`; `line` is the railway's own height there and `over` the tracks whose wires it holds. */
export interface SceneMast { at: Vec2; z: number; line: number; over: Vec2[] }
export interface Scene {
  centre: Vec2;
  radius: number;
  /** Ground heights on a square grid, row-major (y rows): z[j * n + i] is at (x0 + i * step, y0 + j * step). */
  /** `fine`: the cells drawn instead by a finer grid of their own, because a railway cutting goes through them. */
  ground: { x0: number; y0: number; step: number; n: number; z: Float32Array; fine?: { i: number; j: number; z: Float32Array }[] };
  buildings: SceneBuilding[];
  roads: SceneRoad[];
  lines: SceneLine[];
  water: SceneWater[];
  markers: SceneMarker[];
  trees: SceneTree[];
  fences: SceneFence[];
  lamps: SceneLamp[];
  cars: SceneCar[];
  benches: SceneThing[];
  bins: SceneThing[];
  /** Clocks on posts, with a face each way along the street. */
  clocks?: SceneThing[];
  platforms?: ScenePlatform[];
  /** The walls and the stairs of stations below the street. */
  pits?: { walls: PitWall[]; stairs: Stair[]; awnings: Awning[] }[];
  /** The ends of lines that stop at a station: the middle of the two tracks, the way that trains leave, and the line's own height. */
  buffers?: { at: Vec2; dir: Vec2; z: number; half?: number /* from the line's middle to each track, if it is not as elsewhere */ }[];
  spans?: SceneSpan[];
  masts?: SceneMast[];
  /** Those between the platforms of the stations in it, whole. */
  footbridges?: SceneFootbridge[];
  halls?: SceneHall[];
  /** The decks of the raised ones, and of their lines. */
  decks?: SceneDeck[];
  /** Those of the big stations that reach into it, whole. */
  depots?: Depot[];
}
