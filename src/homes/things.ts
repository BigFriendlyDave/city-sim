import type { Rng } from '../core/rng';
import { isReal } from '../gen/names';
import type { City } from '../model/types';
import { relativesOf } from '../people/family';
import { personName } from '../people/register';
import { OCC_INFANT, OCC_PUPIL, OCC_RETIRED, OCC_STUDENT, OCC_WORKER } from '../people/types';
import type { Population } from '../people/types';
import { BED_KINDS } from './furniture';
import type { FloorPlan, Furniture, Thing } from './types';
import {
  ADULT_ITEMS, AT_HOME_ITEMS, BABY_ITEMS, CHILD_ITEMS, ELDER_ITEMS, FILLER_TAGS, LANDING_THINGS, SPARE_THINGS, RELATIVE_MENTIONS, RETIRED_ITEMS, ROOM_THINGS, SCHOOL_ITEMS,
  STUDY_ITEMS, TEEN_ITEMS, WORK_ITEMS, WORK_MENTIONS,
} from './thingsdata';

// Belongings: personal items go in the room where their owner sleeps (a core item by occupation, often an item that
// names a real link, an extra by age); every room is then filled up from its kind's list to 4-12 things (2-12 for
// halls, utility rooms and box rooms; 2-5 for landings, lobbies and spare rooms). Entrance clutter goes only in the hall with the front door; other halls are
// landings or lobbies with their own list. No filler repeats within a home, and no item repeats within a room, unless
// a room would otherwise fall short of its floor.

/** Chance that a resident with something to mention has an item that mentions it. */
const MENTION = 0.45;
const MAX = 12;

/** A pick from `list` avoiding what the room already holds, when it can. */
function pickFree(list: readonly string[], taken: Set<string>, rng: Rng): string {
  const free = list.filter((x) => !taken.has(x));
  return rng.pick(free.length ? free : list);
}

function shuffled<T>(a: readonly T[], rng: Rng): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = rng.int(0, i); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

/** The items one resident owns, most important first. */
function personal(city: City, pop: Population, i: number, rng: Rng, taken: Set<string>): Omit<Thing, 'room' | 'owner'>[] {
  const out: Omit<Thing, 'room' | 'owner'>[] = [];
  const occ = pop.occupation[i], age = pop.age[i];
  // a link worth mentioning: a relative in another home, or the workplace
  const rel = relativesOf(pop, i).filter((r) => (pop.plot[r.i] !== pop.plot[i] || pop.dwelling[r.i] !== pop.dwelling[i]) && !isReal(personName(pop, r.i)));
  const b = pop.work[i] >= 0 && occ === OCC_WORKER ? city.businesses[pop.work[i]] : undefined;
  const biz = b && !isReal(b.name) ? b : undefined;
  let mention: Omit<Thing, 'room' | 'owner'> | null = null;
  if ((rel.length || biz) && rng.chance(MENTION)) {
    // a room-mate may already hold the same item about the same person or firm: word it differently
    if (biz && (!rel.length || rng.chance(0.5))) mention = { what: pickFree(WORK_MENTIONS.map((t) => t.replace('{b}', biz.name)), taken, rng), mentions: { kind: 'business', index: pop.work[i] } };
    else { const r = rng.pick(rel); mention = { what: pickFree(RELATIVE_MENTIONS.map((t) => t.replace('{p}', personName(pop, r.i))), taken, rng), mentions: { kind: 'person', index: r.i } }; }
  }
  const core = occ === OCC_INFANT ? BABY_ITEMS : occ === OCC_PUPIL ? SCHOOL_ITEMS : occ === OCC_STUDENT ? STUDY_ITEMS
    : occ === OCC_WORKER ? WORK_ITEMS : occ === OCC_RETIRED ? RETIRED_ITEMS : AT_HOME_ITEMS;
  if (!(mention && mention.mentions!.kind === 'business')) out.push({ what: pickFree(core, taken, rng) });
  if (mention) out.push(mention);
  if (occ !== OCC_INFANT) out.push({ what: pickFree(age < 12 ? CHILD_ITEMS : age < 18 ? TEEN_ITEMS : age < 70 ? ADULT_ITEMS : ELDER_ITEMS, taken, rng) });
  for (const t of out) taken.add(t.what);
  return out;
}

export function planThings(city: City, pop: Population, plan: FloorPlan, furniture: Furniture[], rng: Rng): Thing[] {
  const out: Thing[] = [];
  // who lives here decides which filler suits
  const ages = plan.rooms.flatMap((r) => r.sleeps).map((i) => pop.age[i]);
  const has = { child: ages.some((a) => a < 16), infant: ages.some((a) => a < 3), older: ages.some((a) => a >= 65) };
  const bedrooms = new Set(furniture.filter((f) => BED_KINDS.includes(f.kind)).map((f) => f.room));
  // the entrance: the hall with the house's front door, or the flat's door onto the common stair
  const front = plan.doors.find((d) => d.between[1] === 'outside') ?? plan.doors.find((d) => d.between[1] === 'stair');
  const entrance = front?.between[0];
  const homeSeen = new Set<string>();
  for (const room of plan.rooms) {
    const mine: Thing[] = [];
    // each sleeper's first item before anyone's second, so a crowded room never drops a resident
    const taken = new Set<string>();
    const per = room.sleeps.map((i) => personal(city, pop, i, rng, taken).map((t): Thing => ({ room: room.id, ...t, owner: i })));
    for (let k = 0; k < 3; k++) for (const list of per) if (list[k]) mine.push(list[k]);
    const own = new Set<string>();
    const kept = mine.filter((t) => !own.has(`${t.owner}|${t.what}`) && own.add(`${t.owner}|${t.what}`)).slice(0, MAX);
    const seen = new Set<string>(kept.map((t) => t.what));
    // a bedroom with nobody in it is a spare room if it has a bed, otherwise (like an empty box room) storage
    const sleepsHere = room.sleeps.length > 0;
    // landings, lobbies and spare rooms hold a few things (2-5), so a big house does not run out of different ones
    const sparse = (room.kind === 'hall' && room.id !== entrance) || (!sleepsHere && (room.kind === 'bedroom' || room.kind === 'study_bedroom'));
    const lo = sparse || room.kind === 'hall' || room.kind === 'utility' || room.kind === 'box_room' ? 2 : 4;
    const want = Math.max(kept.length, rng.int(lo, sparse ? 5 : 9));
    const pool = room.kind === 'bedroom' || room.kind === 'study_bedroom' || room.kind === 'box_room'
      ? (sleepsHere ? ROOM_THINGS[room.kind === 'box_room' ? 'bedroom' : room.kind] : bedrooms.has(room.id) ? SPARE_THINGS : ROOM_THINGS.box_room)
      : room.kind === 'hall' && room.id !== entrance ? LANDING_THINGS : ROOM_THINGS[room.kind];
    const order = shuffled(pool, rng);
    // first pass: nothing already elsewhere in the home; second pass, only if the room is still short of its floor
    for (const pass of [0, 1]) {
      for (const what of order) {
        if (kept.length >= (pass ? lo : want)) break;
        const tag = FILLER_TAGS[what];
        if (tag && !has[tag]) continue;
        if (seen.has(what) || (!pass && homeSeen.has(what))) continue;
        seen.add(what); kept.push({ room: room.id, what });
      }
    }
    for (const t of kept) homeSeen.add(t.what);
    out.push(...kept);
  }
  return out;
}
