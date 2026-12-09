import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { makePicker, makeStationPicker, stationEntrance, stationInfo } from '../../src/map/picking';
import type { City } from '../../src/model/types';
import type { Vec2 } from '../../src/core/geom';

let city: City;
let pick: (p: Vec2) => ReturnType<ReturnType<typeof makePicker>>;
beforeAll(() => {
  city = generateCity(1, { size: 4000 });
  pick = makePicker(city);
}, 60000);

const centroid = (f: Vec2[]): Vec2 => ({ x: f.reduce((s, v) => s + v.x, 0) / f.length, y: f.reduce((s, v) => s + v.y, 0) / f.length });

describe('makePicker', () => {
  it('returns the plot at the centre of its footprint', () => {
    expect(city.plots.length).toBeGreaterThan(100);
    for (let i = 0; i < city.plots.length; i += Math.ceil(city.plots.length / 300)) {
      const p = city.plots[i];
      expect(pick(centroid(p.footprint))?.id).toBe(p.id);
    }
  });

  it('returns null on the river centreline', () => {
    const river = city.water.find((w) => w.kind === 'river')!;
    expect(river).toBeTruthy();
    for (const v of river.centreline) expect(pick(v)).toBeNull();
    for (let i = 1; i < river.centreline.length; i++) {
      const a = river.centreline[i - 1], b = river.centreline[i];
      expect(pick({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeNull();
    }
  });

  it('returns null on road centrelines', () => {
    let n = 0;
    for (const e of city.roads.edges) {
      if (e.cls === 'footpath') continue;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], b = e.pts[i];
        expect(pick({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeNull();
        n++;
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it('returns null outside the city', () => {
    const s = city.size;
    for (const p of [{ x: -5, y: 100 }, { x: 100, y: -5 }, { x: s + 5, y: 100 }, { x: 100, y: s + 5 }, { x: NaN, y: 10 }, { x: -1e9, y: 1e9 }]) {
      expect(pick(p)).toBeNull();
    }
  });
});

describe('makeStationPicker', () => {
  const railCity = generateCity(4, { size: 4000 });
  const pickStation = makeStationPicker(railCity);
  const stations = railCity.rail.nodes.filter((n) => n.station);

  it('hits at each station node and misses 20 px away at mpp 1', () => {
    expect(stations.some((n) => n.station!.underground)).toBe(true);
    for (const n of stations) {
      expect(pickStation({ x: n.x, y: n.y }, 1)?.id).toBe(n.id);
      expect(pickStation({ x: n.x + 5, y: n.y }, 1)?.id).toBe(n.id);
      expect(pickStation({ x: n.x + 20, y: n.y }, 1)).toBeNull();
    }
  });

  it('scales the hit radius with mpp', () => {
    const n = stations[0];
    expect(pickStation({ x: n.x + 20, y: n.y }, 4)?.id).toBe(n.id);
  });

  it('returns no station on a tunnel edge away from stations', () => {
    const tunnels = railCity.rail.edges.filter((e) => e.tunnel);
    expect(tunnels.length).toBeGreaterThan(0);
    let n = 0;
    for (const e of tunnels) {
      for (let i = 1; i < e.pts.length; i++) {
        const q = { x: (e.pts[i - 1].x + e.pts[i].x) / 2, y: (e.pts[i - 1].y + e.pts[i].y) / 2 };
        if (stations.some((s) => Math.hypot(s.x - q.x, s.y - q.y) < 30)) continue;
        expect(pickStation(q, 1)).toBeNull();
        n++;
      }
    }
    expect(n).toBeGreaterThan(0);
  });

  it('hides stations below their marker zoom when a zoom level is given', () => {
    const u = stations.find((s) => s.station!.underground)!;
    expect(pickStation({ x: u.x, y: u.y }, 1, 4)).toBeNull();
    expect(pickStation({ x: u.x, y: u.y }, 1, 5)?.id).toBe(u.id);
  });
});

describe('stationInfo', () => {
  const railCity = generateCity(4, { size: 4000 });
  it('names the lines and, underground, the entrance street', () => {
    const u = railCity.rail.nodes.find((n) => n.station?.underground)!;
    const info = stationInfo(railCity, u);
    expect(info.lineIds.length).toBeGreaterThan(0);
    for (const id of info.lineIds) expect(railCity.rail.lines.find((l) => l.id === id)!.nodeIds).toContain(u.id);
    expect(info.entrance).not.toBeNull();
    expect(railCity.streets.map((s) => s.name)).toContain(info.street);
    const s = railCity.rail.nodes.find((n) => n.station && !n.station.underground)!;
    expect(stationInfo(railCity, s).street).toBeNull();
  });

  it('finds each entrance by road node id, also where ids are not array indices', () => {
    const ents = railCity.transfers.filter((t) => t.kind === 'station_entrance');
    expect(ents.length).toBeGreaterThan(0);
    for (const t of ents) expect(railCity.roads.nodes[t.roadNode].id).toBe(t.roadNode);
    const shuffled: City = { ...railCity, roads: { nodes: railCity.roads.nodes.slice().reverse(), edges: railCity.roads.edges } };
    for (const t of ents) {
      const n = railCity.rail.nodes[t.railNode!];
      const r = railCity.roads.nodes[t.roadNode];
      expect(stationEntrance(railCity, n)).toEqual({ x: r.x, y: r.y });
      expect(stationEntrance(shuffled, n)).toEqual({ x: r.x, y: r.y });
    }
  });
});
