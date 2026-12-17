import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { makeStopPicker, stopForRailNode, stopInfo } from '../../src/map/transit';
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
      for (const s of u) expect(pick({ x: s.at.x + mpp, y: s.at.y }, mpp)?.id).toBe(s.id);
    }
    const r = city.transit!.stops.find((s) => s.railNode !== undefined)!;
    expect(pick(r.at, 1)?.id ?? null).not.toBe(r.id);
    expect(makeStopPicker({ ...city, transit: null })(u[0].at, 1)).toBeNull();
  });
});
