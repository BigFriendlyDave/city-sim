import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import type { Business, CampusUse, Plot, ShoppingArea, Street, WorkKind } from '../model/types';
import { ADJECTIVES, DISTRIBUTION, INDUSTRIAL, OFFICES, RETAIL } from './businessdata';
import type { TradeDef } from './businessdata';
import { STEM_POOL, SURNAMES } from './namedata';
import { sound, streetStem, type Drawn } from './names';

// A named business for every workplace: each business unit of a plot, plus every school, church and campus
// building (one business each). Shops, offices, industrial units, warehouses and shopping-centre units get invented
// names; the large employers, schools, churches, stations and campus buildings take the building's own name. A station
// entrance, whatever its building, is that station's one business.

type Range = readonly [number, number];
const SIZE: Record<'shop' | 'office' | 'industrial' | 'warehouse' | 'shopping' | 'station' | 'entrance' | 'school' | 'academy' | 'church' | 'hospital' | 'council' | 'chambers' | 'police' | 'fire' | 'depot', Range> = {
  shop: [2, 10], office: [8, 80], industrial: [15, 120], warehouse: [10, 80], shopping: [4, 30], station: [3, 40], entrance: [3, 8],
  school: [20, 40], academy: [70, 120], church: [1, 4], hospital: [1500, 3500], council: [40, 150], chambers: [600, 1000],
  police: [50, 150], fire: [25, 60], depot: [150, 400],
};
const CAMPUS_SIZE: Record<CampusUse, Range> = { main: [200, 400], department: [60, 200], library: [25, 60], union: [15, 40], sports: [10, 30], halls: [5, 15] };
const CAMPUS_TRADE: Record<CampusUse, string> = { main: 'university', department: 'university department', library: 'library', union: "students' union", sports: 'sports centre', halls: 'halls of residence' };

type AreaKind = ShoppingArea['kind'];
const WEIGHT_INDEX: Record<AreaKind | 'none', number> = { none: 0, hub: 1, high_street: 0, parade: 2 };

const pickTrade = (r: Rng, defs: readonly TradeDef[], wi: number): TradeDef => r.weighted(defs.map((d) => [d, d.w[wi]] as [TradeDef, number]));

type Form = 'surnameS' | 'surnameCo' | 'surnameSurname' | 'stemWord' | 'adjWord' | 'cityWord';

const FORMS: Record<'retail' | 'office' | 'works', readonly [Form, number][]> = {
  retail: [['surnameS', 3], ['stemWord', 3], ['adjWord', 2.5], ['cityWord', 1.5]],
  office: [['surnameCo', 2.5], ['surnameSurname', 2.5], ['stemWord', 3], ['cityWord', 2]],
  works: [['surnameCo', 2.5], ['stemWord', 4], ['cityWord', 3.5]],
};

function makeName(r: Rng, group: 'retail' | 'office' | 'works', def: TradeDef, stem: string, cityName: string): string {
  const forms = FORMS[group].filter(([f]) => f !== 'surnameS' || def.personal);
  const f = r.weighted(forms.map(([x, w]) => [x, w] as [Form, number]));
  const word = r.pick(def.words);
  switch (f) {
    case 'surnameS': { const n = r.pick(SURNAMES); return n.endsWith('s') ? `${n}'` : `${n}'s`; }
    case 'surnameCo': return `${r.pick(SURNAMES)} & Co`;
    case 'surnameSurname': { const a = r.pick(SURNAMES); let b = r.pick(SURNAMES); if (b === a) b = SURNAMES[(SURNAMES.indexOf(a) + 1) % SURNAMES.length]; return `${a} & ${b}`; }
    case 'stemWord': return `${stem || r.pick(STEM_POOL)} ${word}`;
    case 'adjWord': return `The ${r.pick(ADJECTIVES)} ${word}`;
    case 'cityWord': return r.chance(0.5) ? `${r.pick(STEM_POOL)} ${word}` : `${cityName} ${word}`;
  }
}

/** A building's own name as a business name: stations get "Station" unless the name already ends so. */
export const stationName = (n: string): string => (/\s(Station|Central)$/.test(n) ? n : `${n} Station`);

const WORK_TYPES: ReadonlySet<string> = new Set(['school', 'church', 'university']);
const isWorkplace = (p: Plot): boolean => p.businessUnits > 0 || WORK_TYPES.has(p.type);

/** Names, trades and sizes for every workplace in the city, sorted by id. */
export function buildBusinesses(seed: number, plots: Plot[], streets: Street[], shopping: ShoppingArea[], cityName: string, drawn?: Drawn): Business[] {
  const salt = deriveSeed(seed, 'business');
  const streetById = new Map<string, Street>();
  for (const s of streets) streetById.set(s.id, s);
  const areaOf = new Map<string, AreaKind>();
  const rank: Record<AreaKind, number> = { hub: 3, high_street: 2, parade: 1 };
  for (const a of shopping) for (const id of a.streetIds) { const o = areaOf.get(id); if (!o || rank[a.kind] > rank[o]) areaOf.set(id, a.kind); }
  const used = new Set<string>();
  const out: Business[] = [];
  const sorted = plots.filter(isWorkplace).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const p of sorted) {
    const r = makeRng((p.seed ^ salt) >>> 0);
    const own = p.address.name ?? `${p.address.street}`;
    const add = (unit: number, name: string, trade: string, kind: WorkKind, range: Range): void => {
      out.push({ id: `${p.id}#${unit}`, plotId: p.id, unit, name, trade, kind, size: r.int(range[0], range[1]) });
    };
    const centreNames = new Set<string>();
    const street = streetById.get(p.streetId), renamed = drawn?.streets.get(p.streetId), stem = renamed?.was.stem ?? (street ? streetStem(street) : '');
    const invent = (unit: number, group: 'retail' | 'office' | 'works', defs: readonly TradeDef[], wi: number, kind: WorkKind, range: Range, unique: boolean): void => {
      const def = pickTrade(r, defs, wi);
      let name = makeName(r, group, def, stem, cityName);
      for (let i = 0; i < 24 && used.has(`${name}|${def.trade}`); i++) name = makeName(r, group, def, stem, cityName);
      if (unique) {
        // a shopping centre's units are all different names, whatever their trade
        for (let i = 0; i < 24 && centreNames.has(name); i++) name = makeName(r, group, def, stem, cityName);
        for (let i = 2; centreNames.has(name); i++) name = `${name} ${i}`;
        centreNames.add(name);
      }
      used.add(`${name}|${def.trade}`);
      add(unit, sound(renamed && name.startsWith(`${stem} `) ? renamed.now.stem + name.slice(stem.length) : name), def.trade, kind, range);
    };
    if (p.entrance) {
      add(0, own, p.entrance.line === 'subway' ? 'subway station' : 'railway station', 'station', SIZE.entrance);
      continue;
    }
    switch (p.type) {
      case 'shop': case 'shop_with_flats': {
        const wi = WEIGHT_INDEX[areaOf.get(p.streetId) ?? 'none'];
        for (let u = 0; u < p.businessUnits; u++) invent(u, 'retail', RETAIL, wi, 'shop', SIZE.shop, false);
        break;
      }
      case 'shopping_centre':
        for (let u = 0; u < p.businessUnits; u++) invent(u, 'retail', RETAIL, 1, 'shopping', SIZE.shopping, true);
        break;
      case 'office': for (let u = 0; u < p.businessUnits; u++) invent(u, 'office', OFFICES, WEIGHT_INDEX[areaOf.get(p.streetId) ?? 'none'] === 1 ? 1 : 0, 'office', SIZE.office, false); break;
      case 'industrial': for (let u = 0; u < p.businessUnits; u++) invent(u, 'works', INDUSTRIAL, 0, 'industrial', SIZE.industrial, false); break;
      case 'warehouse': for (let u = 0; u < p.businessUnits; u++) invent(u, 'works', DISTRIBUTION, 0, 'warehouse', SIZE.warehouse, false); break;
      case 'station': add(0, stationName(own), 'railway station', 'station', SIZE.station); break;
      case 'school': {
        const academy = /Academy$/.test(own);
        add(0, own, academy ? 'secondary school' : 'primary school', 'school', academy ? SIZE.academy : SIZE.school);
        break;
      }
      case 'church': add(0, own, 'church', 'church', SIZE.church); break;
      case 'university': {
        const use = p.campus?.use ?? 'main';
        add(0, own, CAMPUS_TRADE[use], 'university', CAMPUS_SIZE[use]);
        break;
      }
      case 'hospital': add(0, own, 'hospital', 'hospital', SIZE.hospital); break;
      case 'council': add(0, own, 'council office', 'council', own === 'City Chambers' ? SIZE.chambers : SIZE.council); break;
      case 'police': add(0, own, 'police station', 'police', SIZE.police); break;
      case 'fire_station': add(0, own, 'fire station', 'fire', SIZE.fire); break;
      case 'bus_depot': add(0, own, 'bus depot', 'depot', SIZE.depot); break;
      case 'rail_depot': add(0, own, 'rail depot', 'depot', SIZE.depot); break;
      default:
        for (let u = 0; u < p.businessUnits; u++) invent(u, 'retail', RETAIL, 0, 'shop', SIZE.shop, false);
    }
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/** The size range a business's own `size` was drawn from (its kind, and for schools, councils and campus buildings, which one). */
export function sizeRange(b: Business, plot: Plot): Range {
  switch (b.kind) {
    case 'school': return b.trade === 'secondary school' ? SIZE.academy : SIZE.school;
    case 'council': return b.name === 'City Chambers' ? SIZE.chambers : SIZE.council;
    case 'university': return CAMPUS_SIZE[plot.campus?.use ?? 'main'];
    case 'station': return plot.entrance ? SIZE.entrance : SIZE.station;
    default: return SIZE[b.kind];
  }
}
