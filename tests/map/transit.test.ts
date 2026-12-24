import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { drawJourney, drawRoute, journeyRows, makeStopPicker, nearerPick, stopForRailNode, stopInfo } from '../../src/map/transit';
import { entranceOf } from '../../src/map/picking';
import { BUS_MIN_Z, TRAM_STOP_MIN_Z } from '../../src/map/style';
import type { Journey } from '../../src/transit/planner';
import { Camera } from '../../src/map/camera';
import { BUS_COLOUR } from '../../src/gen/transit/bus';
import type { City, TransitStop } from '../../src/model/types';

let city: City;
beforeAll(() => { city = generateCity(1, { size: 6000 }); }, 120000);

const stop = (id: string): TransitStop => city.transit!.stops.find((s) => s.id === id)!;

describe('stopInfo', () => {
  it('lists routes with frequency and neighbours', () => {
    const l1 = city.transit!.routes.find((r) => r.id === 'L1')!;
    const ids = l1.stopIds;
    const first = stopInfo(city, stop(ids[0]));
    const r0 = first.routes.find((r) => r.id === 'L1')!;
    expect(r0).toMatchObject({ id: 'L1', every: 15, mode: 'rail', colour: l1.colour, name: l1.name });
    expect(r0.next).toBe(stop(ids[1]).name);
    const last = stopInfo(city, stop(ids[ids.length - 1])).routes.find((r) => r.id === 'L1')!;
    expect(last.next).toBeNull();
    expect(last.prev).toBe(stop(ids[ids.length - 2]).name);

    const loop = city.transit!.routes.find((r) => r.loop)!;
    const s0 = stopInfo(city, stop(loop.stopIds[0]));
    const lr = s0.routes.find((r) => r.id === loop.id)!;
    expect(s0.underground).toBe(true);
    expect(lr.every).toBe(4);
    expect(lr.prev).toBe(stop(loop.stopIds[loop.stopIds.length - 1]).name);
    expect(lr.next).toBe(stop(loop.stopIds[1]).name);
    expect(s0.street).not.toBeNull();
  });

  it('finds the rail stop for a rail node', () => {
    const s = city.transit!.stops.find((x) => x.railNode !== undefined)!;
    expect(stopForRailNode(city, s.railNode!)).toBe(s);
    expect(stopForRailNode({ ...city, transit: null }, s.railNode!)).toBeNull();
    expect(stopForRailNode(city, -1)).toBeNull();
  });

  it('stopInfo before transit', () => {
    const n = city.rail.nodes.find((x) => x.station)!;
    const info = stopInfo({ ...city, transit: null }, null, n);
    expect(info.routes).toEqual([]);
    expect(info.name).toBe(n.station!.name);
  });
});

describe('makeStopPicker', () => {
  it('stop picker finds underground stops at any mpp', () => {
    const pick = makeStopPicker(city);
    const u = city.transit!.stops.filter((s) => s.id.startsWith('u'));
    expect(u.length).toBeGreaterThan(0);
    for (const mpp of [0.5, 4, 30]) {
      // zoom 0: tram stops (pickable from TRAM_STOP_MIN_Z) stay out of the way
      for (const s of u) {
        const at = entranceOf(city, s.id)!.at;
        expect(pick({ x: at.x + mpp, y: at.y }, mpp, 0)?.id).toBe(s.id);
      }
    }
    const r = city.transit!.stops.find((s) => s.railNode !== undefined)!;
    expect(pick(r.at, 1)?.id ?? null).not.toBe(r.id);
    expect(makeStopPicker({ ...city, transit: null })(entranceOf(city, u[0].id)!.at, 1)).toBeNull();
  });
});

describe('tram stops', () => {
  const tram = () => city.transit!.routes.find((r) => r.id === 'T1')!;

  it('stopInfo for a tram stop', () => {
    const s = stop(tram().stopIds[1]);
    const info = stopInfo(city, s);
    expect(info.mode).toBe('tram');
    expect(info.label).toBe(`${s.name} tram stop`);
    expect(info.routes).toContainEqual(expect.objectContaining({ id: 'T1', mode: 'tram', every: 8 }));
    expect(info.entrance).toBeNull();
    expect(info.underground).toBe(false);
  });

  it('a rail node before transit has mode rail', () => {
    const n = city.rail.nodes.find((x) => x.station)!;
    expect(stopInfo({ ...city, transit: null }, null, n).mode).toBe('rail');
  });

  it('tram labels in journey rows', () => {
    const r = tram();
    const [a, b] = [stop(r.stopIds[0]), stop(r.stopIds[2])];
    const j: Journey = {
      minutes: 9,
      legs: [
        { kind: 'wait', stopId: a.id, routeId: 'T1', minutes: 4 },
        { kind: 'ride', routeId: 'T1', board: a.id, alight: b.id, stops: 2, minutes: 4.2, path: [a.at, b.at] },
      ],
    };
    expect(journeyRows(j, city)).toEqual([`Wait 4 min at ${a.name} tram stop`, `Tram 1: ${a.name} → ${b.name}, 2 stops, 5 min`, 'Total 9 min']);
  });

  it('stop picker skips tram stops below TRAM_STOP_MIN_Z', () => {
    const s = stop(tram().stopIds[1]);
    const pick = makeStopPicker(city);
    expect(TRAM_STOP_MIN_Z).toBe(3);
    expect(pick(s.at, 1, 2)).toBeNull();
    expect(pick(s.at, 1, 3)?.id).toBe(s.id);
    expect(pick(s.at, 1)?.id).toBe(s.id);
  });
});

describe('bus stops', () => {
  const bus = () => city.transit!.routes.find((r) => r.mode === 'bus')!;

  it('stopInfo for a bus stop', () => {
    const s = stop(bus().stopIds[1]);
    const info = stopInfo(city, s);
    expect(info.mode).toBe('bus');
    expect(info.label).toBe(`${s.name} bus stop`);
    const r = info.routes.find((x) => x.mode === 'bus')!;
    expect(r).toBeTruthy();
    expect([10, 12, 15, 20]).toContain(r.every);
    expect(info.entrance).toBeNull();
    expect(info.underground).toBe(false);
  });

  it('bus labels in journey rows', () => {
    const r = bus();
    const [a, b] = [stop(r.stopIds[0]), stop(r.stopIds[2])];
    const j: Journey = {
      minutes: 9,
      legs: [
        { kind: 'wait', stopId: a.id, routeId: r.id, minutes: 4 },
        { kind: 'ride', routeId: r.id, board: a.id, alight: b.id, stops: 2, minutes: 4.2, path: [a.at, b.at] },
      ],
    };
    expect(journeyRows(j, city)).toEqual([`Wait 4 min at ${a.name} bus stop`, `${r.name}: ${a.name} → ${b.name}, 2 stops, 5 min`, 'Total 9 min']);
    expect(r.name).toBe(`Bus ${r.id.slice(1)}`);
  });

  it('stop picker: bus stops from BUS_MIN_Z', () => {
    expect(BUS_MIN_Z).toBe(5);
    const pick = makeStopPicker(city);
    const t = city.transit!;
    const busIds = new Set(t.routes.filter((r) => r.mode === 'bus').map((r) => r.id));
    const isBus = (x: TransitStop) => x.routeIds.some((id) => busIds.has(id));
    let checked = 0;
    for (const s of t.stops.filter(isBus).slice(0, 40)) {
      const lo = pick(s.at, 1, 4);
      expect(lo && isBus(lo), s.id).toBeFalsy();
      const hi = pick(s.at, 1, 5)!;
      expect(hi).toBeTruthy();
      if (hi.id !== s.id) expect(Math.hypot(hi.at.x - s.at.x, hi.at.y - s.at.y)).toBe(0);
      else checked++;
    }
    expect(checked).toBeGreaterThan(30);
  });
});

describe('drawRoute', () => {
  it('drawRoute strokes the track and rings the stops', () => {
    const r = city.transit!.routes.find((x) => x.mode === 'bus')!;
    const cam = new Camera(city.size);
    cam.resize(800, 600);
    const strokes: { colour: string; width: number; segs: number }[] = [];
    const arcs: { stroke: string }[] = [];
    let segs = 0;
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
      save() {}, restore() {}, setLineDash() {}, closePath() {}, fill() {},
      beginPath() { segs = 0; }, moveTo() {}, lineTo() { segs++; },
      arc() { arcs.push({ stroke: ctx.strokeStyle }); },
      stroke() { strokes.push({ colour: ctx.strokeStyle, width: ctx.lineWidth, segs }); },
    };
    drawRoute(ctx as unknown as CanvasRenderingContext2D, cam, r, city);
    const track = strokes.filter((x) => x.colour === BUS_COLOUR && x.width === 5);
    expect(track.reduce((n, x) => n + x.segs, 0)).toBe(r.track.length - 1);
    expect(arcs.length).toBe(r.stopIds.length);
  });
});

describe('nearerPick', () => {
  it('a click near both a station and a stop takes the nearer; a tie goes to the station', () => {
    const st = { ...city.rail.nodes.find((n) => n.station)!, x: 2, y: 0 };
    const s = { ...city.transit!.stops.find((x) => x.id.startsWith('t'))!, at: { x: 10, y: 0 } };
    expect(nearerPick({ x: 0, y: 0 }, s, st)).toBe(st);
    expect(nearerPick({ x: 9, y: 0 }, s, st)).toBe(s);
    expect(nearerPick({ x: 6, y: 0 }, s, st)).toBe(st);
    expect(nearerPick({ x: 0, y: 0 }, s, null)).toBe(s);
    expect(nearerPick({ x: 0, y: 0 }, null, st)).toBe(st);
    expect(nearerPick({ x: 0, y: 0 }, null, null)).toBeNull();
  });
});

describe('journeyRows', () => {
  it('journey rows', () => {
    const loop = city.transit!.routes.find((r) => r.loop)!;
    const [a, b, c] = [loop.stopIds[0], loop.stopIds[1], loop.stopIds[3]].map(stop);
    const p = { x: 0, y: 0 };
    const j: Journey = {
      minutes: 16.3,
      legs: [
        { kind: 'walk', from: p, to: a.at, minutes: 5.2, path: [p, a.at] },
        { kind: 'wait', stopId: a.id, routeId: loop.id, minutes: 2 },
        { kind: 'ride', routeId: loop.id, board: a.id, alight: c.id, stops: 3, minutes: 8.1, path: [a.at, b.at, c.at] },
        { kind: 'walk', from: c.at, to: p, minutes: 1.0, path: [c.at, p] },
      ],
    };
    expect(loop.name).toBe('Circle');
    expect(journeyRows(j, city)).toEqual([
      'Walk 6 min',
      `Wait 2 min at ${a.name} Subway`,
      `Circle: ${a.name} → ${c.name}, 3 stops, 9 min`,
      'Walk 1 min',
      'Total 17 min',
    ]);
  });

  it('no journey', () => {
    expect(journeyRows(null, city)).toEqual(['No route found']);
  });

  it('a rail wait names the station', () => {
    const l1 = city.transit!.routes.find((r) => r.id === 'L1')!;
    const s = stop(l1.stopIds[0]);
    const rows = journeyRows({ minutes: 7.5, legs: [{ kind: 'wait', stopId: s.id, routeId: 'L1', minutes: 7.5 }] }, city);
    expect(rows[0]).toMatch(/^Wait 8 min at .*(Station|Central)$/);
    expect(rows[1]).toBe('Total 8 min');
  });
});

describe('underground stations stand at their entrances', () => {
  const subway = () => city.transit!.stops.filter((s) => s.id.startsWith('u'));

  it('stopInfo gives the entrance\'s door and street, and a line to read', () => {
    let numbered = 0, own = 0;
    for (const s of subway()) {
      const e = entranceOf(city, s.id)!;
      const info = stopInfo(city, s);
      expect(info.entrance).toEqual(e.at);
      expect(info.street).toBe(e.plot.address.street);
      expect(info.plotId).toBe(e.plot.id);
      const n = e.plot.address.number;
      if (n !== undefined) { expect(info.doorLine).toContain(`${n}`); expect(info.doorLine!.endsWith(e.plot.address.street)).toBe(true); numbered++; }
      else { expect([e.plot.address.street, `Off ${e.plot.address.street}`]).toContain(info.doorLine); own++; }
    }
    expect(numbered + own).toBeGreaterThan(3);
  });

  it('says "Off <street>" only where the door stands well back from it', () => {
    const s = subway()[0];
    const e = entranceOf(city, s.id)!;
    const moved = (dy: number): City => ({
      ...city,
      plots: [{ ...e.plot, address: { street: 'Test Road', name: e.plot.address.name }, streetId: 'test-road', entrance: { ...e.plot.entrance!, door: { x: 100, y: 100 + dy } } }],
      streets: [{ ...city.streets[0], id: 'test-road', name: 'Test Road', line: [{ x: 0, y: 100 }, { x: 200, y: 100 }] }],
    });
    expect(stopInfo(moved(10), s).doorLine).toBe('Test Road');
    expect(stopInfo(moved(120), s).doorLine).toBe('Off Test Road');
  });

  it('a subway entrance opens its panel before the network arrives', () => {
    const s = subway()[0];
    const e = entranceOf(city, s.id)!;
    const info = stopInfo({ ...city, transit: null }, null, undefined, e.plot);
    expect(info).toMatchObject({ name: s.name, label: `${s.name} Subway`, mode: 'underground', underground: true, routes: [], street: e.plot.address.street });
    expect(info.entrance).toEqual(e.at);
  });

  it('the stop picker hits a subway stop at its door, not at its platform', () => {
    const pick = makeStopPicker(city);
    let apart = 0;
    for (const s of subway()) {
      const at = entranceOf(city, s.id)!.at;
      expect(pick(at, 1, 9)?.id, s.id).toBe(s.id);
      if (Math.hypot(at.x - s.at.x, at.y - s.at.y) > 9) { expect(pick(s.at, 1, 9)?.id).not.toBe(s.id); apart++; }
    }
    expect(apart).toBeGreaterThan(0);
  });

  it('a picked subway route rings the entrances', () => {
    const r = city.transit!.routes.find((x) => x.loop)!;
    const cam = new Camera(city.size);
    cam.resize(800, 600);
    const arcs: [number, number][] = [];
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
      save() {}, restore() {}, setLineDash() {}, closePath() {}, fill() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
      arc(x: number, y: number) { arcs.push([x, y]); },
    };
    drawRoute(ctx as unknown as CanvasRenderingContext2D, cam, r, city);
    expect(arcs.length).toBe(r.stopIds.length);
    for (const id of r.stopIds) {
      const at = entranceOf(city, id)!.at, q = cam.toScreen(at.x, at.y);
      expect(arcs.some(([x, y]) => Math.hypot(x - q.x, y - q.y) < 0.01), id).toBe(true);
    }
  });
});

describe('a journey drawn through a station\'s door', () => {
  const strokes = (c: City, j: Journey) => {
    const cam = new Camera(c.size);
    cam.resize(800, 600);
    const out: { dash: number[]; colour: string; width: number; pts: [number, number][] }[] = [];
    let dash: number[] = [], pts: [number, number][] = [];
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
      save() {}, restore() {}, closePath() {}, fill() {}, arc() {},
      setLineDash(d: number[]) { dash = d; },
      beginPath() { pts = []; },
      moveTo(x: number, y: number) { pts.push([x, y]); },
      lineTo(x: number, y: number) { pts.push([x, y]); },
      stroke() { if (pts.length) out.push({ dash, colour: String(this.strokeStyle), width: this.lineWidth, pts }); pts = []; },
    };
    drawJourney(ctx as unknown as CanvasRenderingContext2D, cam, j, c);
    const screen = (ps: { x: number; y: number }[]): [number, number][] => ps.map((p) => { const q = cam.toScreen(p.x, p.y); return [q.x, q.y]; });
    return { out, screen };
  };
  const setup = () => {
    const [a, b] = city.transit!.stops.filter((s) => entranceOf(city, s.id) && s.id.startsWith('u'));
    const doorA = entranceOf(city, a.id)!.at, doorB = entranceOf(city, b.id)!.at;
    const nodeA = { x: doorA.x + 12, y: doorA.y }, nodeB = { x: doorB.x, y: doorB.y + 12 };
    const home = { x: nodeA.x + 80, y: nodeA.y }, work = { x: nodeB.x, y: nodeB.y + 80 };
    const route = city.transit!.routes.find((r) => r.mode === 'underground')!;
    const walk = (from: { x: number; y: number }, to: { x: number; y: number }) => ({ kind: 'walk' as const, from, to, minutes: 1, path: [from, to] });
    const ride = { kind: 'ride' as const, routeId: route.id, board: a.id, alight: b.id, stops: 1, minutes: 2, path: [a.at, b.at] };
    return { a, b, doorA, doorB, nodeA, nodeB, home, work, walk, ride };
  };

  it('joins the walk to the platform through the door, dashed like the walk, at both ends', () => {
    const { a, b, doorA, doorB, nodeA, nodeB, home, work, walk, ride } = setup();
    const wait = { kind: 'wait' as const, stopId: a.id, routeId: ride.routeId, minutes: 2 };
    const r = strokes(city, { legs: [walk(home, nodeA), wait, ride, walk(nodeB, work)], minutes: 6 });
    const walkStyle = r.out.find((s) => s.dash.length && s.pts.length === 2)!;
    for (const want of [r.screen([nodeA, doorA, a.at]), r.screen([b.at, doorB, nodeB])]) {
      const hit = r.out.find((s) => JSON.stringify(s.pts) === JSON.stringify(want));
      expect(hit, JSON.stringify(r.out.map((s) => s.pts))).toBeDefined();
      expect(hit).toMatchObject({ dash: walkStyle.dash, colour: walkStyle.colour, width: walkStyle.width });
    }
  });

  it('with no walk at an end, joins door and platform; a change of line adds none', () => {
    const { a, b, doorA, doorB, ride } = setup();
    const back = { ...ride, board: b.id, alight: a.id, path: [b.at, a.at] };
    const r = strokes(city, { legs: [ride, back], minutes: 4 });
    const dashed = r.out.filter((s) => s.dash.length).map((s) => s.pts);
    expect(dashed).toEqual([r.screen([doorA, a.at]), r.screen([a.at, doorA])]);
    void doorB;
  });

  it('puts the journey\'s end dots at the doors, not the platforms', () => {
    const { doorA, doorB, ride } = setup();
    const cam = new Camera(city.size);
    cam.resize(800, 600);
    const arcs: [number, number][] = [];
    const ctx = {
      strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
      save() {}, restore() {}, closePath() {}, fill() {}, stroke() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {},
      arc(x: number, y: number) { arcs.push([x, y]); },
    };
    drawJourney(ctx as unknown as CanvasRenderingContext2D, cam, { legs: [ride], minutes: 2 }, city);
    expect(arcs).toEqual([doorA, doorB].map((p) => { const q = cam.toScreen(p.x, p.y); return [q.x, q.y]; }));
  });

  it('a tram or bus ride gets no connector', () => {
    const t = city.transit!.stops.filter((s) => !entranceOf(city, s.id));
    const route = city.transit!.routes.find((r) => r.mode === 'bus')!;
    const r = strokes(city, { legs: [{ kind: 'ride', routeId: route.id, board: t[0].id, alight: t[1].id, stops: 1, minutes: 2, path: [t[0].at, t[1].at] }], minutes: 2 });
    expect(r.out.filter((s) => s.dash.length)).toEqual([]);
  });
});
