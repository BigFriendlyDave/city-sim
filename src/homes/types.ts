// Home interiors: the floor plan of one dwelling, made on demand and never stored.

export type RoomKind = 'living' | 'kitchen' | 'kitchen_living' | 'bedroom' | 'study_bedroom' | 'bathroom' |
  'hall' | 'dining' | 'utility' | 'box_room';

/** Metres, in the plot's local frame: x along the frontage (corner 0 -> corner 1), y into the plot (towards corner 3). */
export interface Rect { x: number; y: number; w: number; h: number }

/** One room. `sleeps` holds the person indices (into the register) who sleep here. */
export interface Room { id: string /* `r${n}` */; kind: RoomKind; floor: number; rect: Rect; sleeps: number[] }

/**
 * A doorway: its centre point on the shared wall, in the plot's local frame. `between[1]` is another room id,
 * 'outside' (a house's front door) or 'stair': a flat's front door onto the common stair, or, in a house, where the
 * internal stair leaves the hall or landing on that floor (the stair joins the floors).
 */
export interface Door { floor: number; x: number; y: number; between: [string, string | 'outside' | 'stair'] }

export interface FloorPlan {
  /** The dwelling's own rectangle in the plot's local frame; every room lies inside it. */
  outline: Rect;
  /** Floor numbers present, ascending (0 is the ground floor). */
  floors: number[];
  rooms: Room[];
  doors: Door[];
  kind: 'flat' | 'house' | 'halls_flat';
  /** What the front door opens onto: the street (houses) or a common close and stair (every kind of flat). */
  frontage: 'street' | 'close';
}

/** One piece of furniture. `occupants` (beds only) holds the person indices who sleep in it. */
export interface Furniture { room: string; kind: string; rect: Rect; occupants?: number[] }

/** One everyday belonging. `mentions` points at a person (a relative in another home) or a business (the owner's workplace). */
export interface Thing {
  room: string;
  what: string;
  owner?: number;
  mentions?: { kind: 'person' | 'business'; index: number };
}

export interface HomePlan extends FloorPlan { furniture: Furniture[]; things: Thing[] }

/** What the page needs to draw one home: its plan, its address, who lives there and what its belongings mention. */
export interface HomeView extends HomePlan {
  /** The formatted address, with the flat. */
  label: string;
  plotId: string;
  dwelling: number;
  /** The residents, in register order, so the page can name owners and sleepers (`index` is the register index). */
  people: { index: number; id: string; name: string; age: number }[];
  /**
   * Keyed `${kind}:${index}` for every `mentions` among the things: a person's name with their id and home plot, or a
   * business's name with its plot.
   */
  mentionLabels: Record<string, { label: string; id?: string; plotId?: string }>;
}
