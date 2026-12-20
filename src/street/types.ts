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
}
/** A step the viewer can take. `heading` is the direction to show its arrow in; `to.heading` is the way of travel on arrival. */
export interface Step { to: Viewpoint; heading: number; streetName: string | null }
/** `left` / `right` are the number ranges of the plots on that side (e.g. "1–15"), or null. */
export interface PlaceLabel { street: string | null; left: string | null; right: string | null }
