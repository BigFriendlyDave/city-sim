import { beforeAll, describe, expect, it } from 'vitest';
import { fnv1a32 } from '../../src/core/hash';
import { generateCity } from '../../src/gen/city';
import type { City, Plot } from '../../src/model/types';
import { DOOR_COLOURS, lookOf } from '../../src/street/looks';
import { buildScene } from '../../src/street/scene';

let city: City;
beforeAll(() => { city = generateCity(1, { size: 15000 }); }, 300_000);

const looks = () => city.plots.flatMap((p) => { const l = lookOf(city, p); return l ? [[p, l] as const] : []; });
const BRICK = ['#a35c45', '#8f4f3f', '#b0694d'];
const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** A jittered brick: one of BRICK with the same step on every channel. */
const isBrick = (wall: string): boolean => BRICK.some((b) => {
  const d = rgb(wall).map((v, i) => v - rgb(b)[i]);
  return Math.max(...d) - Math.min(...d) <= 1 && Math.abs(d[0]) <= 11;
});

describe('surfaces and door colours', () => {
  it('leave every other look field as it was before surfaces, for every plot of seed 1', () => {
    const rows = city.plots.map((p) => { const l = lookOf(city, p); return l && [p.id, l.height, l.storeys, l.roof, l.wall, l.roofColour, l.windows.perStorey, l.windows.spacing, l.doors, l.loading, l.sign, l.entrance]; });
    // re-recorded when stations were named by where they lie (the labels by their doors only); before that
    // taken from 70aa436, which is main's looks plus spacing, doors and loading as they came to be looks
    expect([city.plots.length, fnv1a32(JSON.stringify(rows))]).toEqual([158480, 1635579200]);
  });

  it('gives each building its surface: stone and metal by type, brick by colour, else render', () => {
    const seen = new Set<string>();
    for (const [p, l] of looks()) {
      const want = ['tenement', 'villa', 'church', 'university', 'council'].includes(p.type) ? 'stone'
        : ['warehouse', 'industrial', 'bus_depot', 'rail_depot'].includes(p.type) ? 'metal'
          // (a station's own red is a jitter's width from a brick, but is not one of them)
          : isBrick(l.wall) && p.type !== 'station' && p.type !== 'underground_entrance' ? 'brick' : 'render';
      expect(l.surface, `${p.type} ${l.wall}`).toBe(want);
      seen.add(l.surface);
    }
    expect(seen.size).toBe(4);
  });

  it('gives flat roofs and grey sheds a flat surface, the others slate or tile after their colour', () => {
    const seen = new Set<string>();
    for (const [p, l] of looks()) {
      const [r, , b] = rgb(l.roofColour);
      // tile is red, slate blue-grey and the flat grey of sheds nearly neutral
      const want = l.roof === 'flat' ? 'flat' : r - b > 30 ? 'tile' : ['warehouse', 'industrial', 'bus_depot', 'rail_depot', 'fire_station', 'shop'].includes(p.type) ? 'flat' : 'slate';
      expect(l.roofSurface, `${p.type} ${l.roof} ${l.roofColour}`).toBe(want);
      seen.add(l.roofSurface);
    }
    expect(seen.size).toBe(3);
  });

  it('paints doors one of six colours, at least four of them along a street of 40 houses, the same from any viewpoint', () => {
    expect(new Set(DOOR_COLOURS).size).toBe(6);
    const streets = new Map<string, Plot[]>();
    for (const p of city.plots) {
      if (p.type !== 'terrace' && p.type !== 'semi' && p.type !== 'detached') continue;
      const l = streets.get(p.streetId);
      if (l) l.push(p); else streets.set(p.streetId, [p]);
    }
    const long = [...streets.values()].filter((l) => l.length >= 40).slice(0, 20);
    expect(long.length).toBeGreaterThan(5);
    for (const l of long) {
      const cs = l.slice(0, 40).map((p) => lookOf(city, p)!.doorColour);
      for (const c of cs) expect(DOOR_COLOURS).toContain(c);
      expect(new Set(cs).size).toBeGreaterThanOrEqual(4);
    }
    const at = long[0][0].footprint[0];
    const a = buildScene(city, { pos: at }), b = buildScene(city, { pos: { x: at.x + 60, y: at.y + 20 } });
    const other = new Map(b.buildings.map((x) => [x.plotId, x.doorColour]));
    let both = 0;
    for (const x of a.buildings) if (other.has(x.plotId)) { expect(x.doorColour).toBe(other.get(x.plotId)); both++; }
    expect(both).toBeGreaterThan(20);
  });
});
