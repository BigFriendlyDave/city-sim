import type { Vec2 } from '../core/geom';
import type { CarsAnswer } from '../game/protocol';
import type { SceneCar } from '../street/types';

// What stands in the parking spaces while a case is being played. The street has a car of its own for every space; the
// case says which of them are there now and what stands in the others. Spaces are asked about a little beyond what is in
// view, so that they are known before the player walks up to them, and all are asked about again when the clock moves.

/** What the case says: the time it says it for, and what is in each space asked about. */
export interface Parked { stamp: string; cars: CarsAnswer }
export interface ParkedSource {
  /** The time in the case now, or null if there is none being played. */
  stamp(): string | null;
  /** Null if no case is being played after all. */
  ask(spaces: string[]): Promise<Parked | null>;
  /** The spaces near the viewer, nearest first, to be asked about in turn when nothing is known yet. */
  wanted(): { near: string[]; all: string[] };
  /** Something in view may have changed. */
  changed(): void;
}

export interface ParkedCars {
  /** The cars to draw in place of the street's own. A space not yet known of is left empty. */
  dress(cars: SceneCar[]): SceneCar[];
  /** Ask for whatever is wanted and not known; settles when the nearest are. */
  refresh(): Promise<void>;
  /** Still asking? */
  busy(): boolean;
}

export function parkedCars(src: ParkedSource): ParkedCars {
  /** What is in each space, as of `stamp`; null while nothing is known. */
  let known: Map<string, CarsAnswer[number]> | null = null, stamp: string | null = null;
  let running = false, again = false, failed = false, waiting: (() => void)[] = [];
  const settle = (): void => { const w = waiting; waiting = []; for (const f of w) f(); };
  const forget = (): void => { const had = known !== null; known = null; stamp = null; if (had) src.changed(); };

  /** One question at a time, until nothing wanted is unknown. */
  const loop = async (): Promise<void> => {
    do {
      again = false;
      const now = src.stamp();
      if (now === null) return forget();
      const { near, all } = src.wanted(), held = now === stamp ? known : null;
      const missing = (ids: string[]): string[] => (held ? ids.filter((id) => !held.has(id)) : ids);
      if (held && !missing(near).length) settle();
      // what is near comes first; but when the clock moves, all of it changes at once
      const first = known && !held ? [] : missing(near), ids = first.length ? first : missing(all);
      if (held && !ids.length) continue;
      const answer = await src.ask(ids);
      if (!answer) return forget();
      again = true;
      if (answer.stamp !== now) continue; // the clock moved meanwhile
      const next = held ?? new Map<string, CarsAnswer[number]>();
      ids.forEach((id, i) => next.set(id, answer.cars[i] ?? null));
      known = next;
      stamp = now;
      src.changed();
    } while (again);
  };

  return {
    dress: (cars) => (failed || src.stamp() === null ? cars : cars.flatMap((c) => {
      const k = known?.get(c.id);
      return k ? [{ ...c, id: k.id, shape: k.shape, colour: k.colour }] : [];
    })),
    busy: () => running,
    refresh() {
      const done = new Promise<void>((r) => { waiting.push(r); });
      again = true;
      if (!running) {
        running = true;
        failed = false;
        // if the case cannot say, the street has its own cars
        void loop().catch(() => { failed = true; known = null; stamp = null; src.changed(); }).then(() => { running = false; settle(); });
      }
      return done;
    },
  };
}

/** The spaces for `wanted`: those within `r` of a point, and every one. */
export function nearFirst(spaces: { id: string; at: Vec2 }[], from: Vec2, r: number): { near: string[]; all: string[] } {
  const d = (s: { at: Vec2 }): number => (s.at.x - from.x) ** 2 + (s.at.y - from.y) ** 2;
  return { near: spaces.filter((s) => d(s) <= r * r).map((s) => s.id), all: spaces.map((s) => s.id) };
}
