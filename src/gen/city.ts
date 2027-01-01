import { GENERATOR_VERSION } from '../model/types';
import type { Business, City, District, University, OpenSpace, Plot, ShoppingArea, Street, Terrain, Transfer, TransitNetwork } from '../model/types';
import { pointAtChainage, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { generateTerrain } from './terrain';
import { generateWater } from './water';
import type { Water } from './water';
import { RoadGraph } from './roadgraph';
import { placeCentre, buildCentreGrid } from './centre';
import { buildMainRoads } from './mainroads';
import { buildMotorways } from './motorways';
import { buildRail } from './rail';
import { buildDistricts } from './districts';
import { buildLocalStreets } from './streets';
import { assembleStreets } from './streetnet';
import { nameCity, nameDistricts, nameRivers, nameStations, nameStreets, riverStem, sound, type Drawn } from './names';
import type { Landmark } from './names';
import { chooseCampusSites } from './campus';
import { buildPlots } from './plots';
import { assignAddresses } from './addressing';
import { assignUnits, residentsOf, subUnits, TARGET_RESIDENTS } from './units';
import { buildBusinesses } from './business';
import { buildTransfers } from './transfers';
import { buildTransit } from './transit';
import { buildEntrances } from './entrances';
import { buildStationExits } from './stationexits';
import type { StationExit } from './stationexits';
import type { UndergroundPlan } from './transit/underground';

export { hashCity } from '../core/hash';

export const DEFAULT_SIZE = 15000;

/** Pipeline stages in execution order (the one source of truth for the ordering). */
export const STAGES = [
  'terrain', 'water', 'centre', 'roads', 'rail', 'districts', 'local', 'streets', 'names', 'plots', 'addressing', 'transfers', 'entrances', 'units', 'businesses', 'transit',
] as const;
export type StageName = (typeof STAGES)[number];

export interface GenOptions {
  size?: number;
  onProgress?: (stage: string, frac: number) => void;
}

/** Everything the stages produce, filled in as the pipeline advances. */
export interface Pipeline {
  seed: number;
  size: number;
  t: Terrain;
  w: Water;
  centre: Vec2;
  gridAngle: number;
  gridPolygon: Vec2[];
  g: RoadGraph;
  main: ReturnType<typeof buildMainRoads>;
  motor: ReturnType<typeof buildMotorways>;
  /** Motorway routes (inner first) as edge ids valid until local streets compact the graph. */
  motorRoutes: number[][];
  rail: ReturnType<typeof buildRail>;
  districts: District[];
  districtAt: (x: number, y: number) => number;
  underpasses: Vec2[];
  streets: Street[];
  /** The city's own name (names stage). */
  cityName: string;
  /** Universities and their cores (names stage); later stages place their buildings. */
  universities: University[];
  landmarks: Landmark[];
  /** What was first drawn with another name (names stage). */
  drawn: Drawn;
  plots: Plot[];
  openSpaces: OpenSpace[];
  shopping: ShoppingArea[];
  transfers: Transfer[];
  /** Named workplaces (businesses stage). */
  businesses: Business[];
  /** Plots turned into gap sites to make room for footpaths. */
  converted: number;
  /** The subway plan, its stops entered from their entrance buildings (entrances stage). */
  underground: UndergroundPlan;
  /** Each rail and subway stop's road node before the entrances stage moved any (entrances stage). */
  plannedEntrances: Map<string, number>;
  /** The second footpaths given to cut-off surface stations (entrances stage). */
  stationExits: StationExit[];
  /**
   * The roads as they stood before the second exits (entrances stage). Trams and buses are planned on these: they do
   * not use footpaths, and a street cut where an exit crosses it must not shift their routes. Node ids match `g`.
   */
  transitRoads: RoadGraph;
  transit: TransitNetwork;
}

export interface RunOptions extends GenOptions {
  /** Last stage to run (default: all). */
  until?: StageName;
  /** Called just before a stage runs. */
  before?: (stage: StageName, p: Partial<Pipeline>) => void;
  /** Called after a stage with its elapsed milliseconds. */
  onStageTime?: (stage: StageName, ms: number) => void;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

/**
 * Run the pipeline up to `until`. Each stage function derives its own sub-seed from `seed`
 * (deriveSeed(seed, '<stage>')), so the stages are independent of one another's random draws.
 */
export function runPipeline(seed: number, opts: RunOptions = {}): Partial<Pipeline> {
  const size = opts.size ?? DEFAULT_SIZE;
  const last = opts.until ? STAGES.indexOf(opts.until) : STAGES.length - 1;
  const p: Partial<Pipeline> = { seed, size };
  const k = size / DEFAULT_SIZE;
  const run: Record<StageName, () => void> = {
    terrain: () => { p.t = generateTerrain(seed, size); },
    water: () => { p.w = generateWater(seed, p.t!); },
    centre: () => {
      const c = placeCentre(seed, p.t!, p.w!);
      p.centre = c.centre; p.gridAngle = c.gridAngle; p.gridPolygon = c.gridPolygon;
      p.g = new RoadGraph(size);
      buildCentreGrid(seed, p.t!, c.centre, c.gridAngle, p.g, p.w!.isOpenWater);
    },
    roads: () => {
      p.main = buildMainRoads(seed, p.t!, p.w!, p.centre!, p.g!, p.gridPolygon!);
      p.motor = buildMotorways(seed, p.t!, p.w!, p.gridPolygon!, p.g!);
    },
    rail: () => {
      p.rail = buildRail(seed, p.t!, p.w!, p.centre!, p.gridPolygon!, p.g!);
      // Edge ids of each motorway route, including pieces split by the rail stage; valid until local streets compact the graph.
      p.motorRoutes = p.motor!.routes.map((ids) => p.g!.lineage(ids));
    },
    districts: () => {
      const d = buildDistricts(seed, p.t!, p.w!, p.g!, p.rail!, p.centre!, p.gridPolygon!);
      p.districts = d.districts; p.districtAt = d.districtAt;
    },
    local: () => {
      p.underpasses = buildLocalStreets(seed, p.t!, p.districts!, p.districtAt!, p.w!.isWater, p.rail!.corridor, p.g!).underpasses;
    },
    streets: () => { p.streets = assembleStreets(p.g!, p.centre!, p.districtAt!); },
    names: () => {
      nameDistricts(seed, p.districts!);
      const drawn = nameStations(p.rail!.nodes, p.districts!, p.districtAt!, p.centre!);
      const landmarks: Landmark[] = [];
      for (const n of p.rail!.nodes) if (n.station) landmarks.push({ kind: 'station', at: { x: n.x, y: n.y }, name: drawn.get(n.id)!, now: n.station.name });
      for (const wb of p.w!.bodies) {
        if (wb.kind === 'canal' && wb.centreline.length) landmarks.push({ kind: 'canal', at: wb.centreline[Math.floor(wb.centreline.length / 2)], name: 'Canal' });
      }
      nameRivers(seed, p.w!.bodies);
      for (const wb of p.w!.bodies) {
        if (wb.kind === 'tributary' && wb.name && wb.centreline.length) {
          landmarks.push({ kind: 'river', at: pointAtChainage(wb.centreline, polylineLength(wb.centreline) / 2).pt, name: `${riverStem(wb.name)}side` });
        }
      }
      p.cityName = nameCity(seed, p.districts!);
      p.universities = chooseCampusSites(seed, p as Pipeline, p.cityName);
      for (const u of p.universities) {
        u.cores.forEach((c, i) => landmarks.push({ kind: i === 0 ? 'university' : 'college', at: c.at, name: c.name }));
      }
      p.landmarks = landmarks;
      const stations = new Map(p.rail!.nodes.flatMap((n) => (n.station ? [[sound(n.station.name), drawn.get(n.id)!] as const] : [])));
      p.drawn = { stations, streets: new Map() };
      nameStreets(seed, p.streets!, p.districts!, p.t!, landmarks, p.g!, p.drawn.streets);
      for (const d of p.districts!) d.name = sound(d.name);
      for (const n of p.rail!.nodes) if (n.station) n.station.name = sound(n.station.name);
      p.cityName = sound(p.cityName);
      for (const u of p.universities) { u.name = sound(u.name); for (const c of u.cores) c.name = sound(c.name); }
      for (const l of landmarks) { l.name = sound(l.now ?? l.name); delete l.now; }
    },
    plots: () => {
      const res = buildPlots(seed, {
        size, terrain: p.t!, roads: p.g!, streets: p.streets!, districts: p.districts!, districtAt: p.districtAt!,
        isWater: p.w!.isWater, corridor: p.rail!.corridor, rail: p.rail!, centre: p.centre!, gridAngle: p.gridAngle!,
        water: p.w!.bodies, universities: p.universities!, cityName: p.cityName,
      });
      p.plots = res.plots; p.openSpaces = res.openSpaces; p.shopping = res.shopping;
    },
    addressing: () => { assignAddresses(seed, p.streets!, p.plots!, p.drawn); },
    units: () => {
      assignUnits(seed, p.plots!, TARGET_RESIDENTS, k * k);
      for (const pl of p.plots!) { const u = subUnits(pl); if (u.length) pl.address.subUnits = u; }
    },
    businesses: () => { p.businesses = buildBusinesses(seed, p.plots!, p.streets!, p.shopping!, p.cityName!, p.drawn); },
    // Before units: footpaths that must cross plots turn them into gap sites, so totals see that.
    transfers: () => {
      const stats = { converted: 0 };
      p.transfers = buildTransfers(seed, p.g!, p.rail!, p.w!.graph, p.w!, p.centre!, p.plots!, p.streets!, stats);
      p.converted = stats.converted;
    },
    entrances: () => {
      p.underground = buildEntrances(seed, p as Pipeline);
      // last, so the paths go round the entrance buildings and no station moves for them
      p.transitRoads = p.g!.clone();
      p.stationExits = buildStationExits(p as Pipeline);
    },
    transit: () => { p.transit = buildTransit(seed, p as Pipeline); },
  };
  let tStage = now();
  for (let i = 0; i <= last; i++) {
    const name = STAGES[i];
    opts.before?.(name, p);
    run[name]();
    const t = now();
    opts.onStageTime?.(name, t - tStage);
    tStage = t;
    opts.onProgress?.(name, (i + 1) / (STAGES.length + 1));
  }
  return p;
}

/** The city from a pipeline run through `units`, without its transit network. */
function assembleCity(p: Pipeline, t0: number): City {
  let dwellings = 0, businessUnits = 0;
  for (const pl of p.plots) { dwellings += pl.dwellings; businessUnits += pl.businessUnits; }
  return {
    version: GENERATOR_VERSION, seed: p.seed, name: p.cityName, size: p.size, centre: p.centre, terrain: p.t, water: p.w.bodies, waterGraph: p.w.graph,
    roads: { nodes: p.g.nodes, edges: p.g.edges }, rail: { nodes: p.rail.nodes, edges: p.rail.edges, lines: p.rail.lines },
    districts: p.districts, streets: p.streets, plots: p.plots, openSpaces: p.openSpaces, shopping: p.shopping, transfers: p.transfers, universities: p.universities, businesses: p.businesses,
    transit: null,
    stats: { dwellings, residents: residentsOf(p.plots), businessUnits, plots: p.plots.length, genMs: now() - t0 },
  };
}

/**
 * Generate the whole city for a seed. `onCity` gets the city before the transit stage runs (transit null, genMs the
 * time to that point), so a caller can show the map at once; the returned city has its transit network.
 */
export function generateCity(
  seed: number,
  opts: GenOptions & { onStageTime?: RunOptions['onStageTime']; onCity?: (c: City) => void } = {},
): City {
  const t0 = now();
  let city: City | null = null;
  const p = runPipeline(seed, {
    ...opts,
    before: (stage, q) => {
      if (stage !== 'transit') return;
      city = assembleCity(q as Pipeline, t0);
      opts.onCity?.(city);
    },
  }) as Pipeline;
  const c = city as City | null;
  if (!c) throw new Error('transit stage did not run');
  c.transit = p.transit;
  opts.onProgress?.('done', 1);
  return c;
}
