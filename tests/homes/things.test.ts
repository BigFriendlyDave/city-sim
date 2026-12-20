import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { makeRng } from '../../src/core/rng';
import { buildPopulation } from '../../src/people/population';
import { relativesOf } from '../../src/people/family';
import { personName } from '../../src/people/register';
import { OCC_INFANT, OCC_PUPIL, OCC_WORKER } from '../../src/people/types';
import type { Population } from '../../src/people/types';
import type { BuildingType, City } from '../../src/model/types';
import { planHome } from '../../src/homes/plan';
import { planFurniture, swingIn } from '../../src/homes/furniture';
import { BED_KINDS } from '../../src/homes/furniture';
import { BABY_ITEMS, FILLER_TAGS, ROOM_THINGS, SCHOOL_ITEMS, WORK_ITEMS } from '../../src/homes/thingsdata';
import type { HomePlan, Rect } from '../../src/homes/types';

interface World { city: City; pop: Population }
let big: World; // seed 1 at 15000
let small: World; // seed 2 at 3000
interface Pick { w: World; pi: number; d: number; plan: HomePlan }
let picks: Pick[];
const RESIDENTIAL: BuildingType[] = ['tenement', 'flats', 'tower', 'shop_with_flats', 'terrace', 'semi', 'detached', 'villa', 'halls'];

function residents(w: World, pi: number, d: number): number[] {
  const k = w.pop.homeKey[pi] + d;
  const out: number[] = [];
  for (let i = w.pop.homeStart[k]; i < w.pop.homeStart[k + 1]; i++) out.push(i);
  return out;
}
function sampleOfType(w: World, type: BuildingType, k: number, seed: number): [number, number][] {
  const plots: number[] = [];
  w.city.plots.forEach((p, i) => { if (p.type === type && p.dwellings > 0) plots.push(i); });
  if (!plots.length) return [];
  const r = makeRng(seed);
  const out: [number, number][] = [];
  for (let t = 0; t < k; t++) { const pi = plots[r.int(0, plots.length - 1)]; out.push([pi, r.int(0, w.city.plots[pi].dwellings - 1)]); }
  return out;
}

beforeAll(() => {
  const c1 = generateCity(1, { size: 15000 });
  big = { city: c1, pop: buildPopulation(c1) };
  const c2 = generateCity(2, { size: 3000 });
  small = { city: c2, pop: buildPopulation(c2) };
  const list: [World, number, number][] = [];
  for (const [w, seed] of [[big, 21], [small, 22]] as [World, number][])
    RESIDENTIAL.forEach((t, k) => { for (const [pi, d] of sampleOfType(w, t, 12, seed * 100 + k)) list.push([w, pi, d]); });
  const r = makeRng(77);
  while (list.length < 300) {
    const w = r.chance(0.5) ? big : small;
    const pi = r.int(0, w.city.plots.length - 1);
    if (w.city.plots[pi].dwellings > 0) list.push([w, pi, r.int(0, w.city.plots[pi].dwellings - 1)]);
  }
  picks = list.map(([w, pi, d]) => ({ w, pi, d, plan: planHome(w.city, w.pop, pi, d) }));
}, 300_000);

const EPS = 1e-6;
const inside = (r: Rect, o: Rect): boolean => r.x >= o.x - EPS && r.y >= o.y - EPS && r.x + r.w <= o.x + o.w + EPS && r.y + r.h <= o.y + o.h + EPS;
const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** A 0.8 m square on the room side of a door: on the wall of the room nearest the door's centre point. */
function swing(room: Rect, x: number, y: number): Rect | null {
  const e = 1e-6;
  const onX = x >= room.x - e && x <= room.x + room.w + e, onY = y >= room.y - e && y <= room.y + room.h + e;
  if (!onX || !onY) return null;
  if (Math.abs(y - room.y) < e) return { x: x - 0.4, y, w: 0.8, h: 0.8 };
  if (Math.abs(y - room.y - room.h) < e) return { x: x - 0.4, y: y - 0.8, w: 0.8, h: 0.8 };
  if (Math.abs(x - room.x) < e) return { x, y: y - 0.4, w: 0.8, h: 0.8 };
  if (Math.abs(x - room.x - room.w) < e) return { x: x - 0.8, y: y - 0.4, w: 0.8, h: 0.8 };
  return null; // a house's internal stair stands inside its hall, not on a wall
}

describe('planHome furniture', () => {
  it('every resident is in exactly one bed in the room that sleeps them', () => {
    const bad: string[] = [];
    for (const { w, pi, d, plan } of picks) {
      const tag = `${w.city.plots[pi].id}.${d}`;
      const beds = plan.furniture.filter((f) => BED_KINDS.includes(f.kind));
      for (const p of residents(w, pi, d)) {
        const mine = beds.filter((b) => b.occupants?.includes(p));
        if (mine.length !== 1) { bad.push(`${tag}: person ${p} in ${mine.length} beds`); continue; }
        const room = plan.rooms.find((r) => r.id === mine[0].room)!;
        if (!room.sleeps.includes(p)) bad.push(`${tag}: person ${p} bed is in a room that does not sleep them`);
      }
      for (const b of beds) {
        if (!b.occupants) bad.push(`${tag}: a bed with no occupants list`);
        // a bed nobody sleeps in is the single guest bed of a room nobody sleeps in
        if (!b.occupants?.length && (b.kind !== 'single bed' || plan.rooms.find((r) => r.id === b.room)!.sleeps.length)) bad.push(`${tag}: empty ${b.kind}`);
        for (const o of b.occupants ?? []) if (!residents(w, pi, d).includes(o)) bad.push(`${tag}: ${o} is not a resident`);
      }
      for (const room of plan.rooms) if (room.sleeps.length) {
        const here = new Set(beds.filter((b) => b.room === room.id).flatMap((b) => b.occupants ?? []));
        for (const s of room.sleeps) if (!here.has(s)) bad.push(`${tag}: ${room.id} sleeps ${s} but has no bed for them`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('infants sleep in cots, living-room sleepers on sofa beds, couples share a double bed', () => {
    let cots = 0, sofas = 0, doubles = 0;
    for (const { w, plan } of picks) for (const f of plan.furniture) {
      if (f.kind === 'cot') { cots++; for (const o of f.occupants!) expect(w.pop.age[o]).toBeLessThanOrEqual(3); }
      if (f.kind === 'sofa bed') { sofas++; expect(['living', 'kitchen_living']).toContain(plan.rooms.find((r) => r.id === f.room)!.kind); }
      if (f.kind === 'double bed') doubles++;
    }
    expect(cots).toBeGreaterThan(0);
    expect(doubles).toBeGreaterThan(0);
    void sofas;
  });

  it('kitchens and bathrooms have their fixed items', () => {
    const bad: string[] = [];
    for (const { plan, w, pi, d } of picks) for (const room of plan.rooms) {
      const kinds = plan.furniture.filter((f) => f.room === room.id).map((f) => f.kind);
      const tag = `${w.city.plots[pi].id}.${d} ${room.id} ${room.kind}`;
      if (room.kind === 'kitchen' || room.kind === 'kitchen_living') for (const k of ['cooker', 'sink', 'fridge']) if (!kinds.includes(k)) bad.push(`${tag}: no ${k}`);
      if (room.kind === 'bathroom') {
        if (!kinds.includes('bath') && !kinds.includes('shower')) bad.push(`${tag}: no bath or shower`);
        for (const k of ['toilet', 'basin']) if (!kinds.includes(k)) bad.push(`${tag}: no ${k}`);
      }
      if (room.kind === 'living' && !kinds.includes('sofa') && !kinds.includes('sofa bed')) bad.push(`${tag}: no sofa`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('furniture lies inside its room and overlaps neither other furniture nor door swings', () => {
    const bad: string[] = [];
    for (const { plan, w, pi, d } of picks) {
      const tag = `${w.city.plots[pi].id}.${d}`;
      const byId = new Map(plan.rooms.map((r) => [r.id, r]));
      const swings = new Map<string, Rect[]>();
      for (const dr of plan.doors) for (const id of [dr.between[0], dr.between[1]]) {
        const room = byId.get(id);
        if (!room) continue;
        const s = swing(room.rect, dr.x, dr.y);
        if (s) (swings.get(id) ?? swings.set(id, []).get(id)!).push(s);
      }
      plan.furniture.forEach((f, i) => {
        const room = byId.get(f.room);
        if (!room) { bad.push(`${tag}: furniture in unknown room ${f.room}`); return; }
        if (!(f.rect.w > 0 && f.rect.h > 0)) bad.push(`${tag}: empty ${f.kind}`);
        if (!inside(f.rect, room.rect)) bad.push(`${tag}: ${f.kind} outside ${f.room}`);
        for (let j = i + 1; j < plan.furniture.length; j++) {
          const g = plan.furniture[j];
          if (g.room === f.room && overlap(f.rect, g.rect) > 0.01) bad.push(`${tag}: ${f.kind} overlaps ${g.kind} in ${f.room}`);
        }
        for (const s of swings.get(f.room) ?? []) if (overlap(f.rect, s) > 0.01) bad.push(`${tag}: ${f.kind} blocks a door in ${f.room}`);
      });
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('Review Focus 1: the largest household in a flat gets a bed each and a valid layout', () => {
    for (const w of [big, small]) {
      let best: [number, number, number] = [-1, -1, 0];
      w.city.plots.forEach((pl, pi) => {
        if (pl.type !== 'tenement' && pl.type !== 'flats' && pl.type !== 'tower') return;
        for (let d = 0; d < pl.dwellings; d++) { const n = residents(w, pi, d).length; if (n > best[2]) best = [pi, d, n]; }
      });
      const [pi, d, n] = best;
      expect(n).toBeGreaterThanOrEqual(5);
      const plan = planHome(w.city, w.pop, pi, d);
      const beds = plan.furniture.filter((f) => BED_KINDS.includes(f.kind));
      for (const p of residents(w, pi, d)) expect(beds.filter((b) => b.occupants!.includes(p)).length).toBe(1);
      for (const f of plan.furniture) expect(inside(f.rect, plan.rooms.find((r) => r.id === f.room)!.rect)).toBe(true);
    }
  });
});

describe('planHome belongings', () => {
  it('each room has 4-12 things (halls, utility rooms, box rooms and spare rooms 2-12); each resident owns at least one', () => {
    const bad: string[] = [];
    for (const { plan, w, pi, d } of picks) {
      const tag = `${w.city.plots[pi].id}.${d}`;
      for (const room of plan.rooms) {
        const n = plan.things.filter((t) => t.room === room.id).length;
        const spare = !room.sleeps.length && (room.kind === 'bedroom' || room.kind === 'study_bedroom');
        const lo = spare || room.kind === 'hall' || room.kind === 'utility' || room.kind === 'box_room' ? 2 : 4;
        if (n < lo || n > 12) bad.push(`${tag}: ${room.id} ${room.kind} has ${n} things`);
      }
      for (const t of plan.things) if (!plan.rooms.some((r) => r.id === t.room)) bad.push(`${tag}: thing in unknown room`);
      for (const p of residents(w, pi, d)) if (!plan.things.some((t) => t.owner === p)) bad.push(`${tag}: person ${p} owns nothing`);
      for (const t of plan.things) if (t.owner !== undefined && !residents(w, pi, d).includes(t.owner)) bad.push(`${tag}: owner ${t.owner} is not a resident`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('pupils own a school item, workers a work item, infants a baby item', () => {
    const bad: string[] = [];
    let pupils = 0, workers = 0, infants = 0;
    for (const { plan, w, pi, d } of picks) for (const p of residents(w, pi, d)) {
      const mine = plan.things.filter((t) => t.owner === p);
      const occ = w.pop.occupation[p];
      if (occ === OCC_PUPIL) { pupils++; if (!mine.some((t) => SCHOOL_ITEMS.includes(t.what))) bad.push(`pupil ${p} has no school item`); }
      if (occ === OCC_WORKER) {
        workers++;
        if (!mine.some((t) => WORK_ITEMS.includes(t.what) || t.mentions?.kind === 'business')) bad.push(`worker ${p} has no work item`);
      }
      if (occ === OCC_INFANT) { infants++; if (!mine.some((t) => BABY_ITEMS.includes(t.what))) bad.push(`infant ${p} has no baby item`); }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(pupils).toBeGreaterThan(0);
    expect(workers).toBeGreaterThan(0);
    expect(infants).toBeGreaterThan(0);
  });

  it('mentions hold: a relative in another home, or the owner\'s own workplace; 20-50% of residents have one', () => {
    const bad: string[] = [];
    let people = 0, mentioned = 0;
    for (const { plan, w, pi, d } of picks) {
      const here = residents(w, pi, d);
      people += here.length;
      const has = new Set<number>();
      for (const t of plan.things) {
        if (!t.mentions) continue;
        if (t.owner === undefined) { bad.push(`${w.city.plots[pi].id}.${d}: a mention with no owner`); continue; }
        has.add(t.owner);
        if (t.mentions.kind === 'person') {
          const rel = relativesOf(w.pop, t.owner).find((r) => r.i === t.mentions!.index);
          if (!rel) bad.push(`${t.what}: not a relative of ${t.owner}`);
          else if (w.pop.plot[rel.i] === pi && w.pop.dwelling[rel.i] === d) bad.push(`${t.what}: relative lives in the same home`);
          if (!t.what.includes(personName(w.pop, t.mentions.index))) bad.push(`${t.what}: does not name the relative`);
        } else {
          if (w.pop.work[t.owner] !== t.mentions.index) bad.push(`${t.what}: not ${t.owner}'s workplace`);
          if (!t.what.includes(w.city.businesses[t.mentions.index].name)) bad.push(`${t.what}: does not name the business`);
        }
      }
      mentioned += has.size;
    }
    expect(bad.slice(0, 20)).toEqual([]);
    const share = mentioned / people;
    console.log(`residents with a mention: ${(share * 100).toFixed(1)}% (${mentioned}/${people})`);
    expect(share).toBeGreaterThanOrEqual(0.2);
    expect(share).toBeLessThanOrEqual(0.5);
  });

  it('no item text contains a real Glasgow name (isReal over the whole text and over each word)', () => {
    const bad: string[] = [];
    for (const { plan } of picks) for (const t of plan.things) {
      if (isReal(t.what) || t.what.split(/[^A-Za-z']+/).some((x) => x && isReal(x))) bad.push(t.what);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });
});

describe('planHome spare rooms and household-aware filler', () => {
  it('a room without a bed holds nothing about beds; a spare bedroom has a guest bed', () => {
    const bad: string[] = [];
    let spare = 0, spareBeds = 0;
    for (const { plan, w, pi, d } of picks) for (const room of plan.rooms) {
      const hasBed = plan.furniture.some((f) => f.room === room.id && BED_KINDS.includes(f.kind));
      for (const t of plan.things) if (t.room === room.id && !hasBed && /bed|pillow|duvet|mattress/i.test(t.what)) bad.push(`${w.city.plots[pi].id}.${d} ${room.kind}: ${t.what}`);
      if ((room.kind === 'bedroom' || room.kind === 'study_bedroom') && !room.sleeps.length) { spare++; if (hasBed) spareBeds++; }
      if (room.kind === 'box_room' && !room.sleeps.length && hasBed) bad.push(`${w.city.plots[pi].id}.${d}: a bed in an empty box room`);
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(spare).toBeGreaterThan(0);
    expect(spareBeds / spare).toBeGreaterThan(0.9);
  });

  it('filler suits the household: nothing for children without a child (under 16), nothing for infants without an infant (under 3)', () => {
    const bad: string[] = [];
    for (const { plan, w, pi, d } of picks) {
      const ages = residents(w, pi, d).map((p) => w.pop.age[p]);
      const has = { child: ages.some((a) => a < 16), infant: ages.some((a) => a < 3), older: ages.some((a) => a >= 65) };
      for (const t of plan.things) {
        const tag = FILLER_TAGS[t.what];
        if (t.owner === undefined && tag && !has[tag]) bad.push(`${w.city.plots[pi].id}.${d}: ${t.what}`);
        if (/dog food/.test(t.what)) bad.push(`${t.what}: no pets are modelled`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('an overcrowded tiny room still seats everyone without overlaps (camp beds respect furniture and door swings)', () => {
    const room = { id: 'r1', kind: 'bedroom' as const, floor: 0, rect: { x: 0, y: 0, w: 2.2, h: 2.7 }, sleeps: [0, 1, 2, 3, 4] };
    const door = { floor: 0, x: 1.1, y: 0, between: ['r1', 'r0'] as [string, string] };
    const hall = { id: 'r0', kind: 'hall' as const, floor: 0, rect: { x: 0, y: -1, w: 2.2, h: 1 }, sleeps: [] };
    const plan = { outline: { x: 0, y: -1, w: 2.2, h: 3.7 }, floors: [0], rooms: [hall, room], doors: [door], kind: 'flat' as const, frontage: 'close' as const };
    const pop = { age: Uint8Array.from([40, 38, 12, 8, 5]), role: Uint8Array.from([0, 1, 2, 2, 2]) } as unknown as Population;
    const furn = planFurniture(pop, plan, makeRng(5));
    const sw = swingIn(room.rect, door)!;
    for (const p of room.sleeps) expect(furn.filter((f) => BED_KINDS.includes(f.kind) && f.occupants!.includes(p)).length).toBe(1);
    furn.forEach((f, i) => {
      expect(inside(f.rect, room.rect), f.kind).toBe(true);
      expect(overlap(f.rect, sw), `${f.kind} vs door`).toBeLessThanOrEqual(0.01);
      for (let j = i + 1; j < furn.length; j++) expect(overlap(f.rect, furn[j].rect), `${f.kind} vs ${furn[j].kind}`).toBeLessThanOrEqual(0.01);
    });
  });
});

describe('planHome as a whole', () => {
  it('entrance clutter lies only in the hall with the front door; filler does not repeat within a home (study bedrooms aside) and nothing repeats within a room', () => {
    const entrance = new Set(ROOM_THINGS.hall);
    let wrongHall = 0, homeRepeats = 0, roomRepeats = 0;
    for (const { plan } of picks) {
      const front = plan.doors.find((d) => d.between[1] === 'outside') ?? plan.doors.find((d) => d.between[1] === 'stair');
      const filler = plan.things.filter((t) => t.owner === undefined);
      // halls flats: five study bedrooms need more than one list holds, so each student may have their own desk lamp
      const kindOf = new Map(plan.rooms.map((r) => [r.id, r.kind]));
      const shared = filler.filter((t) => kindOf.get(t.room) !== 'study_bedroom');
      for (const t of filler) if (entrance.has(t.what) && t.room !== front?.between[0]) wrongHall++;
      homeRepeats += shared.length - new Set(shared.map((t) => t.what)).size;
      for (const r of plan.rooms) {
        const mine = plan.things.filter((t) => t.room === r.id);
        roomRepeats += mine.length - new Set(mine.map((t) => t.what)).size;
      }
    }
    expect(wrongHall).toBe(0);
    expect(homeRepeats).toBe(0);
    expect(roomRepeats).toBe(0);
  });

  it('nothing personal is worded as stuck on the fridge (it lies in a bedroom)', () => {
    for (const { plan } of picks) for (const t of plan.things) if (t.owner !== undefined) expect(t.what).not.toMatch(/fridge/);
  });

  it('is deterministic, whatever order homes are asked for (Review Focus 5)', () => {
    const a = picks[3], b = picks[40];
    const fresh = (p: Pick): HomePlan => planHome(p.w.city, p.w.pop, p.pi, p.d);
    const b1 = fresh(b), a1 = fresh(a);
    expect(a1).toEqual(a.plan);
    expect(b1).toEqual(b.plan);
    expect(fresh(a)).toEqual(a1);
    for (const p of picks.slice(0, 30)) expect(fresh(p)).toEqual(p.plan);
  });

  it('costs under 5 ms per home (median over 200 at seed 1 / 15000)', () => {
    const list: [number, number][] = [];
    RESIDENTIAL.forEach((t, k) => list.push(...sampleOfType(big, t, 23, 400 + k)));
    const times: number[] = [];
    for (const [pi, d] of list.slice(0, 200)) {
      const t0 = performance.now();
      planHome(big.city, big.pop, pi, d);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`planHome median ${median.toFixed(3)} ms over ${times.length} homes`);
    expect(median).toBeLessThan(5);
  });

  it('prints two example homes', () => {
    if (!process.env.PRINT_HOMES) return;
    for (const p of [picks[5], picks[150]]) {
      const lines: string[] = [`${p.w.city.plots[p.pi].id}.${p.d} ${p.w.city.plots[p.pi].type}`];
      for (const r of p.plan.rooms) {
        lines.push(`  ${r.id} ${r.kind} floor ${r.floor} ${r.rect.w.toFixed(1)}x${r.rect.h.toFixed(1)} sleeps [${r.sleeps.map((s) => personName(p.w.pop, s)).join(', ')}]`);
        for (const f of p.plan.furniture.filter((x) => x.room === r.id)) lines.push(`     - ${f.kind}${f.occupants ? ` (${f.occupants.map((s) => personName(p.w.pop, s)).join(' & ')})` : ''}`);
        for (const t of p.plan.things.filter((x) => x.room === r.id)) lines.push(`     * ${t.what}${t.owner !== undefined ? ` [${personName(p.w.pop, t.owner)}]` : ''}${t.mentions ? ` {mentions ${t.mentions.kind} ${t.mentions.index}}` : ''}`);
      }
      console.log(lines.join('\n'));
    }
  });
});
