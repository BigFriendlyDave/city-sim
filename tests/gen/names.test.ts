import { describe, it, expect } from 'vitest';
import { buildToStreets } from './helpers';
import { runPipeline, type Pipeline } from '../../src/gen/city';
import { assembleStreets } from '../../src/gen/streetnet';
import {
  nameDistricts, nameRivers, nameStations, nameStreets, normaliseStreetName, curvature, meanGradient, STREET_WORDS,
  type Landmark,
} from '../../src/gen/names';
import { STATION_WORDS, STEM_POOL } from '../../src/gen/namedata';

const DENY = [
  'Sauchiehall', 'Buchanan', 'Argyle', 'Byres', 'Hope', 'Gordon', 'Bath', 'Renfield', 'Duke', 'Dumbarton',
  'Paisley', 'Clarkston', 'Great Western', 'Maryhill', 'Gallowgate', 'Trongate', 'Dalmarnock', 'Pollokshaws',
  'Hillhead', 'Partick', 'Govan', 'Gorbals', 'Anniesland', 'Possilpark', 'Springburn', 'Shettleston',
  'Parkhead', 'Bridgeton', 'Cathcart', 'Langside', 'Shawlands', 'Pollokshields', 'Kelvinside', 'Dennistoun',
  'Cambuslang', 'Rutherglen', 'Queen', 'Union', 'Hanover', 'Wellington', 'Nelson', 'Cowcaddens', 'Candleriggs',
  'Saltmarket', 'Ingram', 'Jamaica', 'Cadogan', 'Elmbank', 'Garscube', 'Blythswood',
].map((s) => s.toLowerCase());

function build(seed: number, size: number) {
  const b = buildToStreets(seed, size);
  const streets = assembleStreets(b.g, b.centre, b.districtAt);
  nameDistricts(seed, b.districts);
  nameStations(b.rail.nodes, b.districts, b.districtAt, b.centre);
  const landmarks: Landmark[] = [];
  for (const n of b.rail.nodes) if (n.station) landmarks.push({ kind: 'station', at: { x: n.x, y: n.y }, name: n.station.name });
  for (const wb of b.w.bodies ?? []) {
    if (wb.kind === 'canal' && wb.centreline.length) landmarks.push({ kind: 'canal', at: wb.centreline[Math.floor(wb.centreline.length / 2)], name: 'Canal' });
  }
  nameStreets(seed, streets, b.districts, b.t, landmarks, b.g);
  return { ...b, streets, landmarks };
}

function checkAll(B: ReturnType<typeof build>, full: boolean) {
  const { streets, districts, g, t } = B;
  const stemOf = (s: { name: string; word: string }) => s.name.slice(0, s.name.length - s.word.length - 1);
  const degAt = (s: (typeof streets)[number]) => {
    const e0 = g.edges[s.edgeIds[0]], e1 = g.edges[s.edgeIds[s.edgeIds.length - 1]];
    const nearest = (e: typeof e0, p: { x: number; y: number }) => {
      const a = g.nodes[e.a], b = g.nodes[e.b];
      return Math.hypot(a.x - p.x, a.y - p.y) <= Math.hypot(b.x - p.x, b.y - p.y) ? e.a : e.b;
    };
    return [g.degree(nearest(e0, s.line[0])), g.degree(nearest(e1, s.line[s.line.length - 1]))];
  };

  it('district names are unique and at least 2 letters', () => {
    const names = districts.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n.length).toBeGreaterThanOrEqual(2);
  });

  it('every street is named, words allowed, full names unique, ids unique slugs matching edges', () => {
    const allowed = new Set<string>(STREET_WORDS);
    const seen = new Set<string>(), ids = new Set<string>();
    for (const s of streets) {
      expect(s.name.length).toBeGreaterThan(0);
      if (s.cls === 'motorway') {
        // motorways are exempt from the word rules: "M<number>"
        expect(s.name).toMatch(/^M\d+$/);
        expect(s.word).toBe('');
      } else {
        expect(allowed.has(s.word)).toBe(true);
        expect(s.name.endsWith(` ${s.word}`)).toBe(true);
      }
      expect(seen.has(s.name)).toBe(false);
      seen.add(s.name);
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(s.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      for (const id of s.edgeIds) expect(g.edges[id].streetId).toBe(s.id);
    }
  });

  it('word rules: Close, Crescent, Brae, main roads', () => {
    let close = 0, cres = 0, brae = 0;
    for (const s of streets) {
      if (s.word === 'Close') {
        close++;
        expect(s.length).toBeLessThan(250);
        expect(Math.min(...degAt(s))).toBe(1);
      }
      if (s.word === 'Crescent') { cres++; expect(curvature(s.line)).toBeLessThan(0.85); }
      if (s.word === 'Brae') { brae++; expect(meanGradient(t, s.line)).toBeGreaterThanOrEqual(0.06); }
      if (s.cls === 'main') expect(['Road', 'Street', 'Gate']).toContain(s.word);
    }
    console.log(`words: ${streets.length} streets, ${close} Close, ${cres} Crescent, ${brae} Brae`);
    if (full) { expect(close).toBeGreaterThan(0); expect(cres).toBeGreaterThan(0); expect(brae).toBeGreaterThan(0); }
  });

  it('street words respect length caps (also landmark-claimed names)', () => {
    const cap: Record<string, number> = { Wynd: 300, Lane: 300, Place: 400, Court: 400, Square: 400, Gardens: 500, Terrace: 900, Brae: 900, Close: 250 };
    for (const s of streets) if (cap[s.word] !== undefined) expect(s.length, s.name).toBeLessThanOrEqual(cap[s.word]);
  });

  it('after nameStreets every non-footpath edge carries an existing street id', () => {
    const ids = new Set(streets.map((s) => s.id));
    for (const e of g.edges) {
      if (e.cls === 'footpath') continue;
      expect(e.streetId, `edge ${e.id}`).toBeDefined();
      expect(e.streetId!.startsWith('#')).toBe(false);
      expect(ids.has(e.streetId!)).toBe(true);
    }
  });

  it('at least 3% of streets take their stem from a district or landmark', () => {
    const dn = new Set(districts.map((d) => d.name));
    const lm = new Set<string>(['Station', 'Canal', 'Riverside', 'Kirk', 'Park']);
    for (const l of B.landmarks) lm.add(l.name.replace(/\s+(Station|Central)$/, ''));
    const n = streets.filter((s) => dn.has(stemOf(s)) || lm.has(stemOf(s))).length;
    console.log(`landmark/district stems: ${n}/${streets.length}`);
    expect(n / streets.length).toBeGreaterThanOrEqual(0.03);
  });

  it('avoids real Glasgow names', () => {
    for (const s of streets) {
      for (const w of s.name.toLowerCase().split(/\s+/)) expect(DENY).not.toContain(w);
      expect(DENY).not.toContain(s.name.toLowerCase().replace(/\s+\w+$/, ''));
    }
    for (const d of districts) for (const w of d.name.toLowerCase().split(/\s+/)) expect(DENY).not.toContain(w);
  });

  it('scale follows district type; orientation untouched', () => {
    const by = new Map(districts.map((d) => [d.id, d.type]));
    for (const s of streets) {
      const ty = by.get(s.districtId)!;
      const want = ['villa', 'scheme', 'estate'].includes(ty) ? 7 : ['industrial', 'docks', 'business_park'].includes(ty) ? 12 : 5;
      expect(s.scale).toBe(want);
    }
  });

  it('station names are unique and real', () => {
    const names = B.rail.nodes.filter((n) => n.station).map((n) => n.station!.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).not.toMatch(/^Station \d+$/);
    expect(B.rail.nodes.filter((n) => n.station?.terminus).every((n) => n.station!.name.endsWith(' Central'))).toBe(true);
  });

  it('every station is named after a real district (no literal "Central" fallback)', () => {
    expect(stationNameProblems(B.rail.nodes, districts)).toEqual([]);
  });
}

/** The district that a station's name is made from, and what tells it from others there. */
function baseOf(stem: string, districts: Set<string>): { base: string; way?: string } | null {
  if (districts.has(stem)) return { base: stem };
  const way = stem.match(/^(North|South|East|West) (.+)$/);
  if (way && districts.has(way[2])) return { base: way[2], way: way[1] };
  const word = STATION_WORDS.find((x) => stem.endsWith(` ${x}`));
  return word && districts.has(stem.slice(0, -word.length - 1)) ? { base: stem.slice(0, -word.length - 1) } : null;
}

/** Stations whose base name is not a district name, or that read "Central Central". */
function stationNameProblems(nodes: { station?: { name: string; terminus: boolean } }[], districts: { name: string }[]): string[] {
  const names = new Set(districts.map((d) => d.name));
  const bad: string[] = [];
  for (const n of nodes) {
    if (!n.station) continue;
    const name = n.station.name;
    if (name.includes('Central Central')) { bad.push(name); continue; }
    const stem = name.replace(/ \d+$/, '').replace(/ (Station|Central)$/, '');
    if (!baseOf(stem, names)) bad.push(name);
  }
  return bad;
}

describe('station names at the map edge and in small cities', () => {
  const cases: [number, number][] = [];
  for (const size of [3000, 4000, 8000]) for (const seed of [1, 2, 3, 5, 7, 8]) cases.push([seed, size]);
  for (const [seed, size] of cases) {
    it(`seed ${seed} size ${size}`, () => {
      const p = runPipeline(seed, { size, until: 'names' }) as Required<Pipeline>;
      expect(stationNameProblems(p.rail.nodes, p.districts)).toEqual([]);
    }, 60000);
  }
});

describe('which way stations lie', () => {
  for (const seed of [22, 433, 1211232]) it(`is what their names say, seed ${seed}`, () => {
    const p = runPipeline(seed, { size: 15000, until: 'names' }) as Required<Pipeline>, names = new Set(p.districts.map((d) => d.name));
    const all = p.rail.nodes.filter((n) => n.station).map((n) => ({ x: n.x, y: n.y, name: n.station!.name, ...baseOf(n.station!.name.replace(/ (Station|Central)$/, ''), names)! }));
    let ways = 0;
    for (const a of all) for (const b of all) {
      if (a === b || a.base !== b.base || !a.way) continue;
      ways++;
      // north is towards y 0
      const further = { North: b.y - a.y, South: a.y - b.y, East: a.x - b.x, West: b.x - a.x }[a.way]!;
      expect(further, `${a.name}, ${b.name}`).toBeGreaterThan(0);
    }
    expect(ways).toBeGreaterThan(15);
    for (const n of [...all.map((a) => a.name), ...names, ...p.streets.map((s) => s.name)]) expect(n).not.toMatch(/Millmill/);
  }, 60_000);
});

describe('names, size 6000', () => {
  for (const seed of [1, 2]) {
    describe(`seed ${seed}`, () => checkAll(build(seed, 6000), false));
  }

  it('is deterministic', () => {
    const a = build(1, 6000), b = build(1, 6000);
    expect(b.streets.map((s) => s.id)).toEqual(a.streets.map((s) => s.id));
    expect(b.districts.map((d) => d.name)).toEqual(a.districts.map((d) => d.name));
  }, 60_000); // two size-6000 builds: about 3 s alone, longer under a full parallel run
});

describe('names, full size seed 1', () => {
  const B = build(1, 15000);
  it('assemble + name speed', () => {
    const b = buildToStreets(1, 15000);
    nameDistricts(1, b.districts);
    const t0 = performance.now();
    const s2 = assembleStreets(b.g, b.centre, b.districtAt);
    nameStreets(1, s2, b.districts, b.t, [], b.g);
    const ms = performance.now() - t0;
    console.log(`full-size assemble+name: ${ms.toFixed(0)} ms for ${s2.length} streets`);
    expect(ms).toBeLessThan(1500);
  }, 60000);
  checkAll(B, true);
});

/** Pairs of streets sharing a pool stem (not a district or landmark stem) within r m that do not meet. */
function nearbySameStemPairs(streets: { name: string; word: string; line: { x: number; y: number }[] }[], districtNames: string[], r: number): string[] {
  const skip = new Set([...districtNames, 'Station', 'Canal', 'Riverside', 'Kirk', 'Park']);
  const by = new Map<string, typeof streets>();
  for (const s of streets) {
    if (!s.word) continue;
    const stem = s.name.slice(0, s.name.length - s.word.length - 1);
    if (skip.has(stem)) continue;
    if (!by.has(stem)) by.set(stem, []);
    by.get(stem)!.push(s);
  }
  const out: string[] = [];
  for (const arr of by.values()) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        let m = Infinity;
        for (const p of arr[i].line) for (const q of arr[j].line) m = Math.min(m, Math.hypot(p.x - q.x, p.y - q.y));
        if (m >= 0.5 && m < r) out.push(`${arr[i].name} / ${arr[j].name} ${m.toFixed(0)} m`);
      }
    }
  }
  return out;
}

describe('pool stems are not repeated by nearby streets that do not meet', () => {
  for (const [seed, size] of [[7, 4000], [1, 6000]] as const) {
    it(`seed ${seed} size ${size}`, () => {
      const p = runPipeline(seed, { size, until: 'names' }) as Required<Pipeline>;
      const pairs = nearbySameStemPairs(p.streets, p.districts.map((d) => d.name), 300);
      console.log(`seed ${seed} size ${size}: ${pairs.length} same-stem pairs within 300 m`, pairs.slice(0, 4));
      expect(pairs.length).toBeLessThanOrEqual(1);
    }, 60000);
  }
});

describe('helpers', () => {
  it('normaliseStreetName', () => {
    expect(normaliseStreetName('45 Hamilton St.')).toBe('45 hamilton street');
    expect(normaliseStreetName('12 Oak Ave, ')).toBe('12 oak avenue');
    expect(normaliseStreetName('Kelvin Gdns')).toBe('kelvin gardens');
    expect(normaliseStreetName('A Rd Dr Cres Pl Ct Sq Ter Terr Av')).toBe('a road drive crescent place court square terrace terrace avenue');
  });
  it('stem pool has at least 300 stems with no real Glasgow names', () => {
    expect(STEM_POOL.length).toBeGreaterThanOrEqual(300);
    for (const s of STEM_POOL) expect(DENY).not.toContain(s.toLowerCase());
  });
});

describe('rivers are named', () => {
  const FORBIDDEN = ['clyde', 'kelvin', 'cart', 'leven', 'forth', 'tay', 'tweed'];
  const named = (seed: number) => {
    const p = runPipeline(seed, { size: 4000, until: 'names' }) as Required<Pipeline>;
    return p.w.bodies.filter((b) => b.kind === 'river' || b.kind === 'tributary');
  };
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`seed ${seed}`, () => {
      const bodies = named(seed);
      expect(bodies.map((b) => b.id).sort()).toEqual(['river', 'tributary-city', 'tributary-far']);
      const names = bodies.map((b) => b.name);
      for (const n of names) {
        expect(n).toMatch(/^(River \w+|\w+ Water|White \w+)$/);
        for (const w of n!.toLowerCase().split(' ')) expect(FORBIDDEN).not.toContain(w);
      }
      expect(new Set(names).size).toBe(3);
      const again = named(seed);
      expect(again.map((b) => b.name)).toEqual(names);
      // nameRivers is a pure function of seed and body ids
      const copy = bodies.map((b) => ({ ...b, name: undefined }));
      nameRivers(seed, copy);
      expect(copy.map((b) => b.name)).toEqual(names);
    }, 60000);
  }
});

describe('Pittsburgh-like rivers are named', () => {
  it('seed 8 (size 6000): river-b is named, distinctly; an upstream name for river A, if any, is distinct too', () => {
    const p = runPipeline(8, { size: 6000, until: 'names' }) as Required<Pipeline>;
    expect(p.t.courses.kind).toBe('pittsburgh');
    const bodies = p.w.bodies.filter((b) => b.kind === 'river' || b.kind === 'tributary');
    const rb = bodies.find((b) => b.id === 'river-b')!;
    const main = bodies.find((b) => b.id === 'river')!;
    expect(rb.name).toMatch(/^(River \w+|\w+ Water|White \w+)$/);
    const names = bodies.map((b) => b.name!);
    if (main.nameUpstream !== undefined) {
      expect(main.splitS).toBeGreaterThan(0);
      names.push(main.nameUpstream);
    }
    expect(new Set(names).size).toBe(names.length);
  }, 120000);
});

