import { describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { accessesOf } from '../../src/street/access';
import { footbridgeOf } from '../../src/street/footbridges';
import { platformsOf } from '../../src/street/platforms';
import { worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import { cacheOf } from '../../src/street/walkers';

/** A city as laid out for the map, and how many of a station's platforms one can walk to. */
function layOut(seed: number) {
  const made = generateCity(seed, { size: 15000 }), laid = relay(made);
  const city: City = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) }, w = worldOf(city);
  const station = (name: string): RailNode => city.rail.nodes.find((n) => n.station?.name === `${name} Station`)!;
  const open = (n: RailNode): string => { const l = accessesOf(w, cacheOf(w)).accessOf(n); return `${l.filter((a) => a.length).length} of ${platformsOf(w, n.id).length}`; };
  const known = new Map(made.roads.edges.map((e) => [e.id, e.pts]));
  /** Every footpath that was laid for the map. */
  const laidPaths = city.roads.edges.filter((e) => e.cls === 'footpath' && !e.within && known.get(e.id) !== e.pts);
  const sound = (): void => {
    expect(laidPaths.length).toBeGreaterThan(0);
    for (const e of laidPaths) for (let s = 1, long = polylineLength(e.pts); s < long - 1; s += 2) {
      const p = pointAtChainage(e.pts, s).pt;
      expect(Math.min(p.x, p.y, city.size - p.x, city.size - p.y), `path ${e.id}`).toBeGreaterThanOrEqual(0);
      for (const q of w.plots.query({ minX: p.x, maxX: p.x, minY: p.y, maxY: p.y })) if (q.type !== 'gap_site') expect(pointInPolygon(p, q.footprint), `path ${e.id}`).toBe(false);
    }
  };
  return { made, city, w, station, open, sound };
}

describe('the last stations that nobody could walk to', () => {
  it('have an island where the path comes in past the buffers, at the edge of the map', () => {
    const { w, station, open, sound } = layOut(5), n = station('North Banbank');
    expect(platformsOf(w, n.id).map((f) => f.island)).toEqual([true, true]);
    expect(open(n)).toBe('2 of 2');
    sound();
  }, 120_000);

  it('have a path from a street on their own side, where another railway is in the way', () => {
    const { made, city, station, open, sound } = layOut(22), n = station('Halford Halt');
    expect(open(n)).toBe('2 of 2');
    const e = city.roads.edges.find((x) => x.meets && x.to === undefined && dist(x.pts[x.pts.length - 1], n) < 0.5)!;
    expect(city.roads.edges.find((x) => x.id === e.meets!.edge)!.streetId).toBeDefined();
    // the old one is still there, for the journeys that were planned along it
    for (const x of made.roads.edges) if (x.cls === 'footpath' && dist(x.pts[0], n) < 0.5) expect(city.roads.edges.some((y) => y.id === x.id)).toBe(true);
    sound();
  }, 120_000);

  it('have a platform and a footbridge once the path is out of the way', () => {
    const { w, station, open, sound } = layOut(3), n = station('Drumfield');
    expect(footbridgeOf(w, n)).not.toBeNull();
    expect(open(n)).toBe('2 of 2');
    sound();
  }, 120_000);

  it('have stairs to both platforms below the street, by a longer way round; but never off the map', () => {
    const { station, open, sound } = layOut(433);
    expect(open(station('South Clachmains'))).toBe('2 of 2');
    expect(open(station('Millholm'))).toBe('1 of 1');
    sound();
  }, 120_000);

  it('can be come to where the platform across the line starts nearer', () => {
    const { station, open } = layOut(11);
    expect(open(station('Branmill'))).toBe('2 of 2');
  }, 120_000);
});
