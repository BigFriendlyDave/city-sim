import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { entranceOf, makePicker, makeStationPicker, stationInfo } from '../../src/map/picking';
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

  const markerOf = (n: (typeof stations)[number]): Vec2 => (n.station!.underground ? entranceOf(railCity, `r${n.id}`)!.at : n);

  it('hits at each station marker (an underground one at its entrance door) and misses 20 px away at mpp 1', () => {
    expect(stations.some((n) => n.station!.underground)).toBe(true);
    for (const n of stations) {
      const m = markerOf(n);
      expect(pickStation({ x: m.x, y: m.y }, 1)?.id).toBe(n.id);
      expect(pickStation({ x: m.x + 5, y: m.y }, 1)?.id).toBe(n.id);
      expect(pickStation({ x: m.x + 20, y: m.y }, 1)).toBeNull();
      // the platform is underground: nothing is picked there
      if (n.station!.underground && Math.hypot(m.x - n.x, m.y - n.y) > 9) expect(pickStation({ x: n.x, y: n.y }, 1)).toBeNull();
    }
  });

  it('scales the hit radius with mpp', () => {
    const n = stations[0];
    const m = markerOf(n);
    expect(pickStation({ x: m.x + 20, y: m.y }, 4)?.id).toBe(n.id);
  });

  it('returns no station on a tunnel edge away from stations', () => {
    const tunnels = railCity.rail.edges.filter((e) => e.tunnel);
    expect(tunnels.length).toBeGreaterThan(0);
    let n = 0;
    for (const e of tunnels) {
      for (let i = 1; i < e.pts.length; i++) {
        const q = { x: (e.pts[i - 1].x + e.pts[i].x) / 2, y: (e.pts[i - 1].y + e.pts[i].y) / 2 };
        if (stations.some((s) => Math.hypot(markerOf(s).x - q.x, markerOf(s).y - q.y) < 30)) continue;
        expect(pickStation(q, 1)).toBeNull();
        n++;
      }
    }
    expect(n).toBeGreaterThan(0);
  });

  it('hides stations below their marker zoom when a zoom level is given', () => {
    const u = stations.find((s) => s.station!.underground)!;
    const m = markerOf(u);
    expect(pickStation({ x: m.x, y: m.y }, 1, 4)).toBeNull();
    expect(pickStation({ x: m.x, y: m.y }, 1, 5)?.id).toBe(u.id);
  });
});

describe('stationInfo', () => {
  const railCity = generateCity(4, { size: 4000 });
  it('names the lines and, underground, the entrance door and street', () => {
    const u = railCity.rail.nodes.find((n) => n.station?.underground)!;
    const info = stationInfo(railCity, u);
    expect(info.lineIds.length).toBeGreaterThan(0);
    for (const id of info.lineIds) expect(railCity.rail.lines.find((l) => l.id === id)!.nodeIds).toContain(u.id);
    const e = entranceOf(railCity, `r${u.id}`)!;
    expect(info.entrance).toEqual(e.at);
    expect(info.street).toBe(e.plot.address.street);
    const s = railCity.rail.nodes.find((n) => n.station && !n.station.underground)!;
    expect(stationInfo(railCity, s).street).toBeNull();
  });
});

describe('entranceOf', () => {
  const c = generateCity(4, { size: 4000 });

  it('gives each underground station\'s entrance door and plot, from the plots alone', () => {
    const stops = [...c.transit!.stops.filter((s) => s.id.startsWith('u')).map((s) => s.id), ...c.rail.nodes.filter((n) => n.station?.underground).map((n) => `r${n.id}`)];
    expect(stops.length).toBeGreaterThan(3);
    const bare: City = { ...c, transit: null, transfers: [] };
    for (const id of stops) {
      const e = entranceOf(bare, id)!;
      expect(e.plot.entrance!.stop, id).toBe(id);
      expect(e.at).toEqual(e.plot.entrance!.door);
    }
  });

  it('is null for an unknown stop and for a surface station', () => {
    expect(entranceOf(c, 'u999')).toBeNull();
    const s = c.rail.nodes.find((n) => n.station && !n.station.underground)!;
    expect(entranceOf(c, `r${s.id}`)).toBeNull();
    expect(entranceOf({ ...c, plots: [], transit: null }, 'u0')).toBeNull();
  });
});
