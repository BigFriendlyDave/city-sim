import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { formatAddress } from '../../src/gen/addressing';
import { subUnits } from '../../src/gen/units';
import { SearchIndex, stationLabel } from '../../src/map/search';
import { districtCentroid } from '../../src/map/labels';
import { entranceOf } from '../../src/map/picking';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { City, Plot } from '../../src/model/types';

let city: City;
let idx: SearchIndex;
beforeAll(() => {
  city = generateCity(1, { size: 4000 });
  idx = new SearchIndex(city);
}, 60000);

const plain = (p: Plot) => p.address.number !== undefined && p.address.numberTo === undefined && !p.address.name;
const abbrev = (s: string) => s
  .replace(/ Street$/, ' st').replace(/ Road$/, ' rd').replace(/ Avenue$/, ' ave').replace(/ Drive$/, ' dr')
  .replace(/ Crescent$/, ' cres').replace(/ Gardens$/, ' gdns').replace(/ Place$/, ' pl').replace(/ Square$/, ' sq')
  .replace(/ Terrace$/, ' terr').replace(/ Court$/, ' ct');

/** A plot whose address is unique in the city. */
function uniquePlot(pred: (p: Plot) => boolean): Plot {
  const count = new Map<string, number>();
  for (const p of city.plots) { const k = formatAddress(p); count.set(k, (count.get(k) ?? 0) + 1); }
  const p = city.plots.find((q) => pred(q) && count.get(formatAddress(q)) === 1);
  if (!p) throw new Error('no plot');
  return p;
}

describe('SearchIndex', () => {
  it('finds a lowercased, abbreviated numbered address first', () => {
    const p = uniquePlot((q) => plain(q) && /(Street|Road|Avenue|Drive)$/.test(q.address.street));
    const q = abbrev(formatAddress(p)).toLowerCase();
    expect(q).not.toBe(formatAddress(p).toLowerCase());
    const r = idx.search(q);
    expect(r[0].label).toBe(formatAddress(p));
    expect(r[0].plotId).toBe(p.id);
  });

  it('matches a street name with and without punctuation, and prefixes', () => {
    const s = city.streets.find((x) => x.cls === 'local')!;
    const r = idx.search(s.name.toUpperCase() + '.');
    expect(r.some((x) => x.streetId === s.id)).toBe(true);
    expect(idx.search(s.name.slice(0, 4)).length).toBeGreaterThan(0);
  });

  it('resolves tenement units written with or without a comma', () => {
    const p = uniquePlot((q) => q.type === 'tenement' && plain(q) && subUnits(q).length > 0);
    const unit = subUnits(p)[1] ?? subUnits(p)[0];
    const base = `${p.address.number} ${p.address.street}`.toLowerCase();
    for (const q of [`${unit}, ${base}`, `${unit} ${base}`]) {
      const r = idx.search(q);
      expect(r[0].plotId).toBe(p.id);
      expect(r[0].label).toBe(formatAddress(p, unit));
    }
  });

  it('resolves "Flat k, n Street" for flats and towers', () => {
    const p = uniquePlot((q) => (q.type === 'flats' || q.type === 'tower') && q.address.number !== undefined && q.address.numberTo === undefined && subUnits(q).length >= 3);
    const r = idx.search(`flat 3, ${p.address.number} ${p.address.street.toLowerCase()}`);
    expect(r[0].plotId).toBe(p.id);
    expect(r[0].label).toBe(formatAddress(p, 'Flat 3'));
  });

  it('finds name-only buildings', () => {
    const p = city.plots.find((q) => q.address.name && q.address.number === undefined)!;
    expect(p).toBeTruthy();
    const r = idx.search(p.address.name!.toLowerCase());
    expect(r.some((x) => x.plotId === p.id)).toBe(true);
  });

  it('returns the district centroid for a district name', () => {
    const d = city.districts[0];
    const r = idx.search(d.name.toLowerCase());
    expect(r[0].label).toBe(d.name);
    expect(r[0].at).toEqual(districtCentroid(d));
  });

  it('returns [] for degenerate queries without throwing', () => {
    for (const q of [',,,', '', '   ', 'zzzz qqq', '/', 'flat', '---', '–']) {
      expect(() => idx.search(q)).not.toThrow();
      expect(idx.search(q)).toEqual([]);
    }
  });

  it('resolves merged-range addresses ("12–14 X St", "12-14 x st") with and without a flat', () => {
    const p = uniquePlot((q) => q.address.number !== undefined && q.address.numberTo !== undefined && !q.address.name && subUnits(q).length > 0);
    const { number: n, numberTo: m, street } = p.address;
    const unit = subUnits(p)[subUnits(p).length - 1];
    for (const q of [`${n}–${m} ${street}`, `${n}-${m} ${abbrev(street).toLowerCase()}`, `${n} - ${m} ${street.toLowerCase()}`]) {
      const r = idx.search(q);
      expect(r[0]?.plotId, q).toBe(p.id);
    }
    for (const q of [`${unit}, ${n}–${m} ${street}`, `${unit} ${n}-${m} ${abbrev(street).toLowerCase()}`, formatAddress(p, unit)]) {
      const r = idx.search(q);
      expect(r[0]?.plotId, q).toBe(p.id);
      expect(r[0]?.label, q).toBe(formatAddress(p, unit));
    }
  });

  it('finds the plot for any address the panel shows (sampled round trip, flats included)', () => {
    const bad: string[] = [];
    let n = 0;
    city.plots.forEach((p, i) => {
      if ((i % 5 !== 0 && !p.entrance) || p.type === 'gap_site' || p.type === 'car_park') return;
      const us = subUnits(p);
      for (const u of us.length ? [us[0], us[us.length - 1], undefined] : [undefined]) {
        const a = formatAddress(p, u);
        const r = idx.search(a);
        n++;
        // a station plot's address is the station itself: the station result stands for it
        // and so is a station's own entrance building, under the station's label
        const ok = p.type === 'underground_entrance'
          ? r[0]?.stopId === p.entrance!.stop || `r${r[0]?.stationId}` === p.entrance!.stop
          : (r[0]?.plotId === p.id || (p.type === 'station' && r[0]?.stationId !== undefined)) && r[0]?.label === a;
        if (!ok) bad.push(`${a} -> ${r[0]?.label ?? 'none'}`);
      }
    });
    expect(n).toBeGreaterThan(1000);
    expect(bad.slice(0, 10)).toEqual([]);
  });

  it('finds the north-west tributary by name, at a point on its centreline', () => {
    const trib = city.water.find((w) => w.id === 'tributary-city')!;
    expect(trib.name).toBeTruthy();
    const r = idx.search(trib.name!);
    expect(r.length).toBe(1);
    expect(r[0].label).toBe(trib.name);
    const d = projectToPolyline(trib.centreline, r[0].at).dist;
    expect(d).toBeLessThan(50);
  });

  it('respects the limit', () => {
    expect(idx.search('1', 3).length).toBeLessThanOrEqual(3);
  });
});

describe('SearchIndex stations', () => {
  // seed 4 at size 4000 is the smallest seed/size here with a low-level tunnel line
  const railCity = generateCity(4, { size: 4000 });
  const railIdx = new SearchIndex(railCity);

  it('finds an underground station by name, at its entrance', () => {
    const n = railCity.rail.nodes.find((x) => x.station?.underground)!;
    expect(n).toBeTruthy();
    const r = railIdx.search(n.station!.name.toLowerCase()).filter((x) => x.stationId === n.id);
    expect(r).toHaveLength(1);
    expect(r[0].label).toBe(stationLabel(n.station!.name));
    expect(r[0].at).toEqual(entranceOf(railCity, `r${n.id}`)!.at);
  });

  it('finds every station by name', () => {
    for (const n of railCity.rail.nodes) {
      if (!n.station) continue;
      const r = railIdx.search(n.station.name, 20);
      expect(r.some((x) => x.stationId === n.id), n.station.name).toBe(true);
    }
  });

  it('never doubles the word Station, and gives a surface station one result', () => {
    for (const n of railCity.rail.nodes) {
      if (!n.station) continue;
      const r = railIdx.search(n.station.name, 20);
      for (const x of r) expect(x.label).not.toMatch(/Station Station|Central Station/);
      const own = r.filter((x) => x.label === stationLabel(n.station!.name));
      expect(own.length, n.station.name).toBe(1);
      expect(own[0].stationId).toBe(n.id);
    }
  });
});

describe('SearchIndex: a Pittsburgh-like river', () => {
  // seed 8: the main river's reach above the confluence has its own name (nameUpstream, above splitS)
  it('finds both names of the main river, each on its own reach', async () => {
    const { generateTerrain } = await import('../../src/gen/terrain');
    const { generateWater } = await import('../../src/gen/water');
    const { nameRivers } = await import('../../src/gen/names');
    const water = generateWater(8, generateTerrain(8, 15000)).bodies;
    nameRivers(8, water);
    const main = water.find((b) => b.id === 'river')!;
    expect(main.nameUpstream).toBeDefined();
    const only = { districts: [], water, rail: { nodes: [], edges: [], lines: [] }, streets: [], plots: [], universities: [], businesses: [] } as unknown as City;
    const ix = new SearchIndex(only);
    const up = ix.search(main.nameUpstream!.toLowerCase())[0], down = ix.search(main.name!.toLowerCase())[0];
    expect(up.label).toBe(main.nameUpstream);
    expect(down.label).toBe(main.name);
    expect(projectToPolyline(main.centreline, up.at).s).toBeLessThan(main.splitS!);
    expect(projectToPolyline(main.centreline, down.at).s).toBeGreaterThan(main.splitS!);
  }, 60000);
});

describe('underground stops', () => {
  it('finds underground stops after addTransit', () => {
    const c = generateCity(1, { size: 6000 });
    const i = new SearchIndex(c);
    const loop = c.transit!.routes.find((r) => r.loop)!;
    const s = c.transit!.stops.find((x) => x.id === loop.stopIds[0])!;
    // a subway station is known from its entrance building, before the network arrives
    expect(i.search(s.name, 20).filter((r) => r.stopId === s.id).length).toBe(1);
    i.addTransit(c.transit!);
    const hit = i.search(s.name, 20).find((r) => r.stopId === s.id)!;
    expect(hit).toBeTruthy();
    expect(hit.label).toBe(`${s.name} Subway`);
    expect(hit.at).toEqual(entranceOf(c, s.id)!.at);
  }, 120000);
});

describe('tram stops', () => {
  it('finds tram stops after addTransit', () => {
    const c = generateCity(1, { size: 6000 });
    const i = new SearchIndex(c);
    const t1 = c.transit!.routes.find((r) => r.id === 'T1')!;
    const s = c.transit!.stops.find((x) => x.id === t1.stopIds[1])!;
    i.addTransit(c.transit!);
    const hit = i.search(s.name, 20).find((r) => r.stopId === s.id)!;
    expect(hit).toBeTruthy();
    expect(hit.label).toBe(`${s.name} tram stop`);
    expect(hit.at).toEqual(s.at);
  }, 120000);
});

describe('bus stops', () => {
  it('finds bus stops after addTransit', () => {
    const c = generateCity(1, { size: 6000 });
    const i = new SearchIndex(c);
    i.addTransit(c.transit!);
    const bus = c.transit!.routes.find((r) => r.mode === 'bus')!;
    const s = c.transit!.stops.find((x) => x.id === bus.stopIds[1])!;
    const hit = i.search(s.name, 50).find((r) => r.stopId === s.id)!;
    expect(hit).toBeTruthy();
    expect(hit.label).toBe(`${s.name} bus stop`);
  }, 120000);
});

describe('universities', () => {
  it('search finds a university', () => {
    expect(city.universities.length).toBeGreaterThan(0);
    for (const u of city.universities) {
      const hit = idx.search(u.name, 20).find((r) => r.label === u.name);
      expect(hit, u.name).toBeTruthy();
    }
    expect(idx.search('university of', 20).some((r) => r.label === city.universities[0].name)).toBe(true);
  });

  it('a university result opens its main building (the one nearest the main core)', () => {
    for (const u of city.universities) {
      const mains = city.plots.filter((p) => p.campus?.use === 'main' && p.campus.universityId === u.id);
      expect(mains.length, u.name).toBeGreaterThan(0);
      const centre = (p: Plot) => ({ x: p.footprint.reduce((a, v) => a + v.x, 0) / p.footprint.length, y: p.footprint.reduce((a, v) => a + v.y, 0) / p.footprint.length });
      const main = [...mains].sort((a, b) => dist(centre(a), u.cores[0].at) - dist(centre(b), u.cores[0].at))[0];
      const hit = idx.search(u.name, 20).find((r) => r.label === u.name)!;
      expect(hit.plotId, u.name).toBe(main.id);
      expect(dist(hit.at, centre(main))).toBeLessThan(1e-6);
    }
  });

  it('a university is found without its leading "University of"', () => {
    for (const u of city.universities) {
      const m = /^University of (.+)$/.exec(u.name);
      if (!m) continue;
      const bare = m[1].toLowerCase();
      expect(idx.search(bare, 20).some((r) => r.label === u.name), bare).toBe(true);
    }
    expect(city.universities.some((u) => u.name.startsWith('University of '))).toBe(true);
  });

  it('search finds a department in each of its buildings', () => {
    // a subject taught in two buildings: copy one building's subject into another of the same university
    const campus = city.plots.filter((p) => p.campus && p.campus.departments.length > 0);
    expect(campus.length).toBeGreaterThan(1);
    const a = campus[0], b = campus.find((p) => p !== a && p.campus!.universityId === a.campus!.universityId)!;
    const subject = a.campus!.departments[0];
    const plots = city.plots.map((p) => (p === b ? { ...p, campus: { ...p.campus!, departments: [...p.campus!.departments, subject] } } : p));
    const c2: City = { ...city, plots };
    const i2 = new SearchIndex(c2);
    const uniName = (p: Plot): string => c2.universities.find((u) => u.id === p.campus!.universityId)!.name;
    for (const [ix, c] of [[idx, city], [i2, c2]] as const) {
      const housing = c.plots.filter((p) => p.campus?.departments.includes(subject));
      expect(housing.length).toBe(c === c2 ? 2 : 1);
      const hits = ix.search(subject.toLowerCase(), 50).filter((r) => r.label.startsWith(`${subject}, `));
      expect(hits.map((r) => r.plotId).sort()).toEqual(housing.map((p) => p.id).sort());
      for (const p of housing) {
        const r = hits.find((h) => h.plotId === p.id)!;
        expect(r.label).toBe(`${subject}, ${p.address.name}, ${uniName(p)}`);
      }
    }
    // every subject anywhere is found in every building housing it
    for (const p of campus) for (const s of p.campus!.departments) {
      expect(idx.search(s, 50).some((r) => r.plotId === p.id && r.label === `${s}, ${p.address.name}, ${uniName(p)}`), s).toBe(true);
    }
  });
});

describe('business search', () => {
  it('finds a business by a prefix of its name, carrying its plot', () => {
    const b = city.businesses.find((x) => x.kind === 'shop' && x.name.length > 6)!;
    const prefix = b.name.slice(0, b.name.length - 2);
    const res = idx.search(prefix, 50);
    const hit = res.find((r) => r.plotId === b.plotId && r.label.startsWith(b.name));
    expect(hit, b.name).toBeDefined();
  });
});

describe('underground stations are found once, at their entrances', () => {
  const c = generateCity(4, { size: 4000 });
  const before = new SearchIndex(c);
  const after = new SearchIndex(c);
  after.addTransit(c.transit!);
  const entrances = c.plots.filter((p) => p.entrance);

  it('one result for the station, whether asked by name or by the entrance\'s full name, and none for its building or staff', () => {
    expect(entrances.some((p) => p.entrance!.line === 'subway')).toBe(true);
    expect(entrances.some((p) => p.entrance!.line === 'rail')).toBe(true);
    expect(entrances.some((p) => p.type === 'underground_entrance')).toBe(true);
    for (const idx of [before, after]) {
      for (const p of entrances) {
        const e = p.entrance!;
        const name = p.address.name!;
        const base = name.replace(/ (subway station|Station)$/, '');
        const rail = e.line === 'rail';
        const label = rail ? name : `${base} Subway`;
        // a low-level station's own name ends in "Station"; a subway station is asked both ways
        for (const q of rail ? [name] : [base, name]) {
          const rs = idx.search(q, 20);
          const own = rs.filter((r) => r.label === label);
          expect(own.length, `${q}: ${rs.map((r) => r.label).join('; ')}`).toBe(1);
          expect(own[0].at).toEqual(entranceOf(c, e.stop)!.at);
          if (rail) expect(`r${own[0].stationId}`).toBe(e.stop);
          else expect(own[0].stopId).toBe(e.stop);
          // neither the building (as a plot) nor its business adds a second entry
          for (const r of rs) if (r.plotId === p.id) expect.fail(`${q} also gives ${r.label}`);
        }
      }
    }
  });

  it('the address each entrance plot shows finds it once: the station for its own building, the plot for a host', () => {
    for (const idx of [before, after]) {
      for (const p of entrances) {
        const e = p.entrance!;
        const a = formatAddress(p);
        const rs = idx.search(a, 20);
        const isStation = (r: (typeof rs)[number]): boolean => r.stopId === e.stop || `r${r.stationId}` === e.stop;
        expect(rs.filter((r) => isStation(r) || r.plotId === p.id).length, `${a}: ${rs.map((r) => r.label).join('; ')}`).toBe(1);
        if (p.type === 'underground_entrance') expect(isStation(rs[0]), a).toBe(true);
        else {
          expect(rs[0]?.plotId, a).toBe(p.id);
          expect(rs[0].label).toBe(a);
          // and by name, number and street, or name and street, as any named building
          const n = p.address.name!;
          for (const q of [`${n} ${p.address.number} ${p.address.street}`, `${n} ${p.address.street}`]) {
            expect(idx.search(q, 20).some((r) => r.plotId === p.id), q).toBe(true);
          }
        }
      }
    }
  });

  it('a host is still found by its number and street, an own building is not a plot result', () => {
    const host = entrances.find((p) => p.type !== 'underground_entrance')!;
    expect(before.search(`${host.address.number} ${host.address.street}`).some((r) => r.plotId === host.id)).toBe(true);
  });

  it('searches with no transit and in a city with no subway', () => {
    const none = new SearchIndex({ ...c, transit: null, plots: c.plots.filter((p) => !p.entrance), businesses: [] });
    expect(() => none.search('a', 20)).not.toThrow();
  });
});
