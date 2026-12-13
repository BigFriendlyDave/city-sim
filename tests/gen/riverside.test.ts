import { describe, it, expect } from 'vitest';
import { buildNorthSide, buildRiverSide } from '../../src/gen/riverside';
import { buildToDistricts } from './helpers';
import { layoutCourses } from '../../src/gen/courses';
import { norm, perp } from '../../src/core/geom';
import { dcos, dsin } from '../../src/core/dmath';
import type { Vec2 } from '../../src/core/geom';
import type { WaterBody } from '../../src/model/types';

const SIZE = 4000;
const WIDTH = 100;

/** Legacy bank test: y against the centreline interpolated at x (first crossing). */
function legacyRiverY(cl: Vec2[], x: number): number {
  for (let i = 1; i < cl.length; i++) {
    const a = cl[i - 1], b = cl[i];
    if ((a.x - x) * (b.x - x) <= 0 && a.x !== b.x) return a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
  }
  throw new Error('x outside river');
}

/**
 * A river flowing west along y = 2006, which at x = 2550 loops clockwise (on screen) round a circle
 * of radius 700 about (2200, 1400) and leaves the loop at x = 1850, still heading west. x runs
 * backwards for 350 m on the way up the right side, and the neck between entry and exit is open.
 */
/** A river body of constant width along a centreline (closed polygon: left side forward, right side back). */
function body(id: string, cl: Vec2[], width: number): WaterBody {
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < cl.length; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(cl.length - 1, i + 1)];
    const n = perp(norm({ x: b.x - a.x, y: b.y - a.y }));
    left.push({ x: cl[i].x + n.x * width / 2, y: cl[i].y + n.y * width / 2 });
    right.push({ x: cl[i].x - n.x * width / 2, y: cl[i].y - n.y * width / 2 });
  }
  return { id, kind: 'river', centreline: cl, width: cl.map(() => width), polygon: left.concat(right.reverse()) };
}

/** Straight centreline from a to b in 50 m steps, extended 100 m past each end so it leaves the map cleanly. */
function line(a: Vec2, b: Vec2): Vec2[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y), u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  const pts: Vec2[] = [];
  for (let s = -100; s <= L + 100; s += 50) pts.push({ x: a.x + u.x * s, y: a.y + u.y * s });
  return pts;
}

function loopingRiver(): WaterBody {
  const C = { x: 2200, y: 1400 }, R = 700;
  const cl: Vec2[] = [];
  for (let x = SIZE; x > 2550; x -= 50) cl.push({ x, y: 2006 });
  // angles in whole degrees from 60 down to -240, i.e. 60 -> 0 -> -90 -> -180 -> -240 (= 120)
  const deg = Math.PI / 180;
  for (let a = 60; a >= -240; a -= 2) cl.push({ x: C.x + R * dcos(a * deg), y: C.y + R * dsin(a * deg) });
  for (let x = 1800; x >= 0; x -= 50) cl.push({ x, y: 2006 });
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < cl.length; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(cl.length - 1, i + 1)];
    const n = perp(norm({ x: b.x - a.x, y: b.y - a.y }));
    left.push({ x: cl[i].x + n.x * WIDTH / 2, y: cl[i].y + n.y * WIDTH / 2 });
    right.push({ x: cl[i].x - n.x * WIDTH / 2, y: cl[i].y - n.y * WIDTH / 2 });
  }
  return { id: 'river', kind: 'river', centreline: cl, width: cl.map(() => WIDTH), polygon: left.concat(right.reverse()) };
}

describe('buildRiverSide', () => {
  it('splits a looping river correctly', () => {
    const river = loopingRiver();
    const xs = river.centreline.map((p) => p.x);
    expect(xs.some((x, i) => i > 0 && x > xs[i - 1])).toBe(true); // x really does go backwards
    const rs = buildRiverSide(SIZE, [river], { x: 200, y: 200 });
    expect(rs.side({ x: 200, y: 200 })).toBe(1);
    expect(rs.side({ x: 200, y: 3800 })).toBe(-1);
    expect(rs.side({ x: 3500, y: 200 })).toBe(1);
    expect(rs.side({ x: 3500, y: 3800 })).toBe(-1);
    // the loop's interior is open to the south through the neck, so it is south bank
    expect(rs.side({ x: 2200, y: 1900 })).toBe(-1);
    expect(rs.side({ x: 2200, y: 1400 })).toBe(-1);
    // inside the loop on its east side: the old function-of-x test says north, the truth is south
    const p = { x: 2800, y: 1500 };
    expect(p.y < legacyRiverY(river.centreline, p.x)).toBe(true);
    expect(rs.side(p)).toBe(-1);
    // just outside the loop is north
    expect(rs.side({ x: 2200, y: 500 })).toBe(1);
    // cells inside the river take the side of the nearer bank
    expect(rs.side({ x: 3500, y: 1965 })).toBe(1);
    expect(rs.side({ x: 3500, y: 2045 })).toBe(-1);
  });

  it('dist is zero on the centreline and ~d at a perpendicular offset d', () => {
    const rs = buildRiverSide(SIZE, [loopingRiver()], { x: 200, y: 200 });
    for (const d of [0, 50, 300]) {
      expect(Math.abs(rs.dist({ x: 3500, y: 2006 - d }) - d)).toBeLessThanOrEqual(3);
      expect(Math.abs(rs.dist({ x: 500, y: 2006 + d }) - d)).toBeLessThanOrEqual(3);
    }
    // far from the river, and across the loop, the nearest segment is still found
    expect(Math.abs(rs.dist({ x: 3900, y: 2306 }) - 300)).toBeLessThanOrEqual(3);
    expect(Math.abs(rs.dist({ x: 2200, y: 1400 }) - 700)).toBeLessThanOrEqual(3);
  });

  it('real city: side agrees with which bank roads cross', () => {
    const b = buildToDistricts(1, 6000);
    let checked = 0;
    for (const e of b.g.edges) {
      if (e.bridge || e.pts.length === 0) continue;
      const first = b.w.side(e.pts[0]);
      for (const q of e.pts) expect(b.w.side(q), `edge ${e.id}`).toBe(first);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('a river entering through the top edge: the anchor side is 1, across is -1', () => {
    const S = 15000;
    const river = body('river', line({ x: 7500, y: 0 }, { x: 15000, y: 7500 }), 150);
    // anchor below-left of the diagonal; the far side is the top-right corner
    const rs = buildRiverSide(S, [river], { x: 6000, y: 6000 });
    expect(rs.region({ x: 6000, y: 6000 })).toBe(0);
    expect(rs.side({ x: 6000, y: 6000 })).toBe(1);
    expect(rs.side({ x: 500, y: 500 })).toBe(1); // the top-left corner is on the anchor side too
    expect(rs.side({ x: 13000, y: 1500 })).toBe(-1);
    expect(rs.region({ x: 13000, y: 1500 })).toBe(1);
    // seeded from the anchor, not an edge: the anchor on the corner side flips the answer
    const rs2 = buildRiverSide(S, [river], { x: 13000, y: 1500 });
    expect(rs2.side({ x: 13000, y: 1500 })).toBe(1);
    expect(rs2.side({ x: 6000, y: 6000 })).toBe(-1);
  });

  it('three-way Pittsburgh layout: three regions, the anchor region is 0', () => {
    const S = 4000;
    const C = { x: 2000, y: 2000 };
    const a = body('river', line({ x: 0, y: 1000 }, C).concat(line(C, { x: 4000, y: 2000 })), 100);
    const b = body('river-b', line({ x: 2000, y: 4000 }, C), 80);
    const anchor = { x: 1500, y: 2600 }; // in the wedge between A (from the west) and B (from the south)
    const rs = buildRiverSide(S, [a, b], anchor);
    expect(rs.region(anchor)).toBe(0);
    const ids = new Set([rs.region({ x: 500, y: 3500 }), rs.region({ x: 3500, y: 3500 }), rs.region({ x: 2000, y: 500 })]);
    expect(ids.size).toBe(3);
    expect(rs.region({ x: 500, y: 3500 })).toBe(0);
    expect(rs.side({ x: 3500, y: 3500 })).toBe(-1);
    expect(rs.side({ x: 2000, y: 500 })).toBe(-1);
    // dist covers both bodies
    expect(Math.abs(rs.dist({ x: 2300, y: 3500 }) - 300)).toBeLessThanOrEqual(3);
    expect(Math.abs(rs.dist({ x: 3000, y: 2200 }) - 200)).toBeLessThanOrEqual(3);
  });

  it('wet cells take the region of the nearest dry cell, ties to region 0', () => {
    const S = 4000;
    // centred on a cell centre with 7 wet cells across (rows 77-83), so row 80 is equidistant from both banks
    const river = body('river', line({ x: 0, y: 2012.5 }, { x: 4000, y: 2012.5 }), 190);
    for (const anchor of [{ x: 2000, y: 500 }, { x: 2000, y: 3500 }]) {
      const rs = buildRiverSide(S, [river], anchor);
      const north = anchor.y < 2000 ? 1 : -1;
      expect(rs.dist({ x: 1000, y: 1950 })).toBeLessThan(95); // really wet
      expect(rs.side({ x: 1000, y: 1950 })).toBe(north); // nearer the north bank
      expect(rs.side({ x: 1000, y: 2080 })).toBe(-north as 1 | -1); // nearer the south bank
      expect(rs.region({ x: 1000, y: 2012.5 })).toBe(0); // the tie goes to region 0, whichever bank that is
    }
  });

  it('drops land regions under 1 km^2 x k^2 into their largest neighbour', () => {
    const S = 4000; // k = 4000 / 15000, so the floor is about 71,000 m^2
    // A crosses the map; an L-shaped spur B cuts off a ~270 m x 170 m corner (~46,000 m^2) at the top right
    const a = body('river', line({ x: 0, y: 2000 }, { x: 4000, y: 2000 }), 100);
    const b = body('river-b', line({ x: 3700, y: -100 }, { x: 3700, y: 200 }).concat(line({ x: 3700, y: 200 }, { x: 4100, y: 200 })), 60);
    const rs = buildRiverSide(S, [a, b], { x: 2000, y: 3000 });
    expect(rs.region({ x: 1000, y: 1000 })).toBe(1);
    expect(rs.region({ x: 3900, y: 60 })).toBe(1); // merged into the north region
    expect(rs.side({ x: 3900, y: 60 })).toBe(-1);
  });

  it('a region bigger than the floor is kept', () => {
    const S = 4000;
    const a = body('river', line({ x: 0, y: 2000 }, { x: 4000, y: 2000 }), 100);
    // ~900 m x 870 m corner, well over the floor
    const b = body('river-b', line({ x: 3000, y: -100 }, { x: 3000, y: 900 }).concat(line({ x: 3000, y: 900 }, { x: 4100, y: 900 })), 60);
    const rs = buildRiverSide(S, [a, b], { x: 2000, y: 3000 });
    expect(rs.region({ x: 3500, y: 400 })).toBe(2);
  });

  for (const S of [15000, 4000]) {
    it(`real layouts, size ${S}, seeds 1-12: the anchor is on side 1; 2 regions (Glasgow-like) or 3 (Pittsburgh-like)`, () => {
      const kinds = new Set<string>();
      for (let seed = 1; seed <= 12; seed++) checkLayout(layoutCourses(seed, S), S, kinds);
      checkLayout(layoutCourses(1, S, { forcePittsburgh: true }), S, kinds);
      expect(kinds.has('glasgow')).toBe(true);
    });
  }
});

/** Bodies from the main course(s) only: a 150 m river on 'river' and, in Pittsburgh-like cities, 105 m on 'river-b'. */
function checkLayout(c: ReturnType<typeof layoutCourses>, S: number, kinds: Set<string>): void {
  const tag = `${c.kind} size ${S}`;
  const bodies = c.courses.filter((x) => x.id === 'river' || x.id === 'river-b').map((x) => body(x.id, x.pts, x.id === 'river' ? 150 : 105));
  const rs = buildRiverSide(S, bodies, c.anchor);
  expect(rs.side(c.anchor), tag).toBe(1);
  expect(rs.region(c.anchor), tag).toBe(0);
  const seen = new Set<number>();
  for (let y = 125; y < S; y += 250) for (let x = 125; x < S; x += 250) {
    const p = { x, y };
    if (rs.dist(p) > 120) seen.add(rs.region(p));
  }
  expect(seen.size, tag).toBe(c.kind === 'pittsburgh' ? 3 : 2);
  kinds.add(c.kind);
}

describe('buildNorthSide (interim, until Tasks 4-7 read regions)', () => {
  it('keeps the old meaning: 1 is the side reached from the top edge', () => {
    const river = loopingRiver();
    const ns = buildNorthSide(SIZE, river);
    expect(ns.side({ x: 200, y: 200 })).toBe(1);
    expect(ns.side({ x: 200, y: 3800 })).toBe(-1);
    expect(ns.side({ x: 2800, y: 1500 })).toBe(-1); // inside the loop, open to the south
    expect(ns.side({ x: 3500, y: 1965 })).toBe(1);
    expect(ns.side({ x: 3500, y: 2045 })).toBe(-1);
    // unlike buildRiverSide, the anchor plays no part: a southern city still reads north as 1
    const rs = buildRiverSide(SIZE, [river], { x: 200, y: 3800 });
    expect(rs.side({ x: 200, y: 200 })).toBe(-1);
    expect(ns.dist({ x: 3500, y: 1706 })).toBeCloseTo(rs.dist({ x: 3500, y: 1706 }), 9);
  });
});
