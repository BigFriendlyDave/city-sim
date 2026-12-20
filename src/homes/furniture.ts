import type { Rng } from '../core/rng';
import { ROLE_HEAD, ROLE_PARTNER } from '../people/types';
import type { Population } from '../people/types';
import type { Door, FloorPlan, Furniture, Rect, Room } from './types';

// Furniture: each room gets its pieces placed one at a time, wall-first, never overlapping what is already there or
// the swing of a door (a 0.8 m square on the room side of each door). Every piece has a list of sizes, largest first,
// and takes the first that fits. Beds come first: every sleeper is in exactly one bed item (a double bed shared by a
// couple, a cot for an infant, a sofa bed in the living room; when a room is too small, sharers take a bunk).

export const BED_KINDS: readonly string[] = ['single bed', 'double bed', 'bunk bed', 'cot', 'sofa bed', 'camp bed'];

const SWING = 0.8;
const TOL = 1e-6;
const STEP = 0.1;

type Size = [number, number];
/** One piece: its kind, its sizes (largest first), and whether the room is incomplete without it. */
interface Piece { kind: string; sizes: Size[] }

const overlaps = (a: Rect, b: Rect): boolean => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > TOL && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > TOL;

/** The door's swing square in a room, or null if the door is not on one of the room's walls. */
export function swingIn(room: Rect, door: Door): Rect | null {
  const { x, y } = door;
  if (x < room.x - TOL || x > room.x + room.w + TOL || y < room.y - TOL || y > room.y + room.h + TOL) return null;
  if (Math.abs(y - room.y) < TOL) return { x: x - SWING / 2, y, w: SWING, h: SWING };
  if (Math.abs(y - room.y - room.h) < TOL) return { x: x - SWING / 2, y: y - SWING, w: SWING, h: SWING };
  if (Math.abs(x - room.x) < TOL) return { x, y: y - SWING / 2, w: SWING, h: SWING };
  if (Math.abs(x - room.x - room.w) < TOL) return { x: x - SWING, y: y - SWING / 2, w: SWING, h: SWING };
  return null;
}

/** The first free place for a piece of one of its sizes (either way round), against a wall if possible. */
function find(room: Rect, taken: Rect[], sizes: Size[], rng: Rng): Rect | null {
  for (const [sw, sh] of sizes) for (const [w, h] of sw === sh ? [[sw, sh]] : [[sw, sh], [sh, sw]]) {
    if (w > room.w + TOL || h > room.h + TOL) continue;
    const x1 = room.x + room.w - w, y1 = room.y + room.h - h;
    const free = (x: number, y: number): Rect | null => {
      const r = { x, y, w, h };
      for (const t of taken) if (overlaps(r, t)) return null;
      return r;
    };
    // corners first (starting at a random one), then along the walls, then anywhere
    const corners: [number, number][] = [[room.x, room.y], [x1, room.y], [x1, y1], [room.x, y1]];
    const s = rng.int(0, 3);
    for (let k = 0; k < 4; k++) { const [x, y] = corners[(s + k) % 4]; const r = free(x, y); if (r) return r; }
    const nx = Math.floor((x1 - room.x) / STEP + TOL), ny = Math.floor((y1 - room.y) / STEP + TOL);
    const along: [number, number][] = [];
    for (let i = 1; i <= nx; i++) { const x = Math.min(x1, room.x + i * STEP); along.push([x, room.y], [x, y1]); }
    for (let j = 1; j <= ny; j++) { const y = Math.min(y1, room.y + j * STEP); along.push([room.x, y], [x1, y]); }
    const off = along.length ? rng.int(0, along.length - 1) : 0;
    for (let k = 0; k < along.length; k++) { const [x, y] = along[(off + k) % along.length]; const r = free(x, y); if (r) return r; }
    for (let i = 1; i * 2 < nx; i++) for (let j = 1; j * 2 < ny; j++) { const r = free(room.x + i * 2 * STEP, room.y + j * 2 * STEP); if (r) return r; }
  }
  return null;
}

const PIECES: Record<string, Piece> = {
  cooker: { kind: 'cooker', sizes: [[0.6, 0.6], [0.5, 0.5]] },
  sink: { kind: 'sink', sizes: [[0.8, 0.6], [0.6, 0.5], [0.45, 0.4]] },
  fridge: { kind: 'fridge', sizes: [[0.6, 0.6], [0.5, 0.5], [0.4, 0.4]] },
  table: { kind: 'table', sizes: [[1.2, 0.8], [0.9, 0.7]] },
  sofa: { kind: 'sofa', sizes: [[2.0, 0.9], [1.6, 0.8], [1.2, 0.7]] },
  armchair: { kind: 'armchair', sizes: [[0.8, 0.8]] },
  tv: { kind: 'tv unit', sizes: [[1.2, 0.4]] },
  coffee: { kind: 'coffee table', sizes: [[1.0, 0.5]] },
  bookcase: { kind: 'bookcase', sizes: [[0.8, 0.3]] },
  wardrobe: { kind: 'wardrobe', sizes: [[1.0, 0.6], [0.8, 0.5]] },
  drawers: { kind: 'chest of drawers', sizes: [[0.8, 0.45]] },
  desk: { kind: 'desk', sizes: [[1.2, 0.6]] },
  shelves: { kind: 'shelves', sizes: [[0.8, 0.3]] },
  diningTable: { kind: 'dining table', sizes: [[1.6, 0.9], [1.2, 0.8]] },
  sideboard: { kind: 'sideboard', sizes: [[1.2, 0.45]] },
  washer: { kind: 'washing machine', sizes: [[0.6, 0.6], [0.5, 0.5]] },
  dryer: { kind: 'tumble dryer', sizes: [[0.6, 0.6]] },
  shower: { kind: 'shower', sizes: [[0.9, 0.9], [0.8, 0.8], [0.7, 0.7]] },
  bath: { kind: 'bath', sizes: [[1.7, 0.7]] },
  toilet: { kind: 'toilet', sizes: [[0.4, 0.7], [0.35, 0.55]] },
  basin: { kind: 'basin', sizes: [[0.5, 0.4], [0.4, 0.3]] },
  shoes: { kind: 'shoe rack', sizes: [[0.7, 0.3]] },
};

interface Who { i: number; age: number; role: number }

/** All furniture of a plan. `people` are looked up from the register by the plan's sleepers. */
export function planFurniture(pop: Population, plan: FloorPlan, rng: Rng): Furniture[] {
  const out: Furniture[] = [];
  const swings = new Map<string, Rect[]>();
  const byId = new Map<string, Room>(plan.rooms.map((r) => [r.id, r]));
  for (const d of plan.doors) for (const id of d.between) {
    const room = byId.get(id);
    const s = room ? swingIn(room.rect, d) : null;
    if (s) (swings.get(id) ?? swings.set(id, []).get(id)!).push(s);
  }
  for (const room of plan.rooms) {
    const taken: Rect[] = [...(swings.get(room.id) ?? [])];
    const put = (p: Piece, extra?: Partial<Furniture>): Furniture | null => {
      const r = find(room.rect, taken, p.sizes, rng);
      if (!r) return null;
      taken.push(r);
      const f: Furniture = { room: room.id, kind: p.kind, rect: r, ...extra };
      out.push(f);
      return f;
    };
    const all = (...ps: Piece[]): void => { for (const p of ps) put(p); };
    const P = PIECES;
    const sleepers: Who[] = room.sleeps.map((i) => ({ i, age: pop.age[i], role: pop.role[i] }));
    switch (room.kind) {
      case 'kitchen': all(P.cooker, P.sink, P.fridge, P.table); break;
      case 'kitchen_living':
        if (sleepers.length) beds(room, sleepers, taken, out, rng);
        all(P.cooker, P.sink, P.fridge);
        if (!sleepers.length) put(P.sofa);
        all(P.tv, P.table, P.armchair);
        break;
      case 'living':
        if (sleepers.length) beds(room, sleepers, taken, out, rng); else put(P.sofa);
        all(P.tv, P.armchair, P.coffee, P.bookcase);
        break;
      case 'bedroom': case 'study_bedroom': case 'box_room':
        if (sleepers.length) {
          beds(room, sleepers, taken, out, rng);
          all(P.wardrobe, P.drawers);
          if (sleepers.some((s) => s.age >= 5) || room.kind === 'study_bedroom') put(P.desk);
        } else all(P.desk, P.shelves, P.drawers);
        break;
      case 'bathroom': {
        const w = room.rect.w, h = room.rect.h;
        // a bath needs room for its length along one wall, with the toilet and basin beside or beyond it
        if (Math.max(w, h) >= 2.1 && Math.min(w, h) >= 1.5 && w * h >= 3.5 && put(P.bath)) all(P.toilet, P.basin);
        else all(P.shower, P.toilet, P.basin);
        break;
      }
      case 'dining': all(P.diningTable, P.sideboard); break;
      case 'utility': all(P.washer, P.dryer, P.shelves); break;
      case 'hall': if (room.rect.w >= 1.6 && room.rect.h >= 1.6) all(P.shoes); break;
    }
  }
  return out;
}

const SINGLE: Piece = { kind: 'single bed', sizes: [[0.9, 2.0], [0.8, 1.9], [0.75, 1.8]] };
const DOUBLE: Piece = { kind: 'double bed', sizes: [[1.5, 2.0], [1.35, 1.9], [1.2, 1.9]] };
const COT: Piece = { kind: 'cot', sizes: [[0.7, 1.3], [0.6, 1.1]] };
const SOFA_BED: Piece = { kind: 'sofa bed', sizes: [[2.0, 0.9], [1.8, 0.8], [1.6, 0.8]] };
const CAMP: Piece = { kind: 'camp bed', sizes: [[0.6, 1.8], [0.55, 1.2], [0.4, 0.8]] };

/** Every sleeper in the room into exactly one bed item (a bunk or double bed takes more than one). */
function beds(room: Room, sleepers: Who[], taken: Rect[], out: Furniture[], rng: Rng): void {
  const living = room.kind === 'living' || room.kind === 'kitchen_living';
  const placed: Furniture[] = [];
  const add = (p: Piece, occupants: number[]): Furniture | null => {
    const r = find(room.rect, taken, p.sizes, rng);
    if (!r) return null;
    taken.push(r);
    const f: Furniture = { room: room.id, kind: p.kind, rect: r, occupants };
    placed.push(f); out.push(f);
    return f;
  };
  const adults = sleepers.filter((s) => s.age >= 18 && (s.role === ROLE_HEAD || s.role === ROLE_PARTNER));
  const pair = !living && adults.length === 2 && sleepers.length >= 2 ? adults : [];
  if (pair.length) add(DOUBLE, pair.map((s) => s.i));
  const rest = sleepers.filter((s) => !pair.includes(s)).sort((a, b) => b.age - a.age || a.i - b.i);
  for (const s of rest) {
    const piece = living ? SOFA_BED : s.age <= 2 ? COT : SINGLE;
    if (add(piece, [s.i]) || add(CAMP, [s.i])) continue;
    // no floor space left: share a bed that already exists (a bunk), or squeeze one in regardless
    const host = placed.find((f) => f.kind !== 'cot' && f.kind !== 'double bed' && f.occupants!.length < 3);
    if (host) { host.occupants!.push(s.i); if (host.kind === 'single bed' || host.kind === 'camp bed') host.kind = 'bunk bed'; continue; }
    const r = room.rect;
    const f: Furniture = { room: room.id, kind: 'camp bed', rect: { x: r.x, y: r.y, w: Math.min(0.6, r.w), h: Math.min(1.8, r.h) }, occupants: [s.i] };
    placed.push(f); out.push(f);
  }
  if (pair.length && !placed.some((f) => f.kind === 'double bed')) {
    // the couple's double bed did not fit: two beds, or a bunk if even that fails
    for (const s of pair) if (!add(SINGLE, [s.i]) && !add(CAMP, [s.i])) {
      const host = placed.find((f) => f.kind !== 'cot' && f.occupants!.length < 3);
      if (host) { host.occupants!.push(s.i); if (host.kind === 'single bed' || host.kind === 'camp bed') host.kind = 'bunk bed'; } else {
        const r = room.rect;
        const f: Furniture = { room: room.id, kind: 'camp bed', rect: { x: r.x, y: r.y, w: Math.min(0.6, r.w), h: Math.min(1.8, r.h) }, occupants: [s.i] };
        placed.push(f); out.push(f);
      }
    }
  }
}
