// How big station platforms are. On its own, since what stations are made of needs it before they are placed.

/** A platform's edge and its back, from the middle of the line, and its top above the line's own height (m). */
export const PLATFORM = { near: 3.45, far: 6.45, top: 1.05 } as const;
/** At each end a platform slopes down to the ground (m). */
export const SLOPE = 4;
/** In a station whose lines all end there the platforms reach this far each way from its middle (m). */
export const HALL_PLATFORM = 38;
