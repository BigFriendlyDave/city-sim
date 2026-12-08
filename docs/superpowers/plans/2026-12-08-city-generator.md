# City Generator & Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From a seed, generate a deterministic, Glasgow-flavoured 15 km × 15 km
city with terrain, water, roads, railways, districts, plots and UK-style
addresses. Show it in a browser as a zoomable, clickable, searchable top-down
map.

**Architecture:** This is a pure-TypeScript generation pipeline (`src/gen/*`).
It runs in a Web Worker, built on deterministic core utilities (`src/core/*`),
and produces one `City` object (`src/model/types.ts`). The browser map
(`src/map/*`) draws the `City` as cached Canvas 2D tiles, with a label/overlay
pass, picking and search on top.

**Tech Stack:** TypeScript 5 (strict), Vite, Vitest, `quickjs-emscripten`
(second JS engine for the determinism test), and the preinstalled Playwright
Chromium for end-to-end tests. Do not run `playwright install`.

**Spec:** `docs/superpowers/specs/2026-12-08-city-generator-design.md`

## Global Constraints

- Project root: `/home/user/city-sim`. All paths below are relative to it.
- City size default `15000` m square. Every generator takes `size` so that
  tests can use smaller cities (e.g. 3000 or 4000).
- **Coordinates:** metres, origin top-left, x east, y south (north = smaller y).
- **Determinism:**
  - Code in `src/core` and `src/gen` must not call `Math.random`,
    `Math.sin/cos/tan/asin/acos/atan/atan2/exp/log/pow/hypot/cbrt` or
    `**` on non-integer exponents.
  - Use `src/core/dmath.ts` instead.
  - `Math.sqrt`, `floor`, `ceil`, `round`, `abs`, `min`, `max`, `sign` and
    `trunc` are allowed, since IEEE 754 makes them exact.
  - No `Date`, no iteration over `Set`/`Map` of objects keyed by insertion
    from unordered sources, no `Array.prototype.sort` without a total-order
    comparator (ties broken by id).
- Each pipeline stage gets its own sub-seed: `deriveSeed(citySeed, "<stage>")`.
- `GENERATOR_VERSION = 1` is exported from `src/model/types.ts` and stored on
  `City`.
- Plot IDs are stable strings derived from the address, never from array
  indices: `"<streetId>|<number or name>|<side>"`. Street IDs are slugs of
  the street name plus a disambiguating suffix only if needed.
- Target residents: 650,000–800,000 at 2.1 people per dwelling (full size); calibration target 725,000.
- Full-size generation should finish in ≤ 12 s in Node on the dev box (spec:
  about 10 s on a laptop).
- The map must hold 60 fps pan/zoom with 150k–250k plots.
- Street words come only from: Road, Street, Avenue, Drive, Terrace, Place,
  Gate, Brae, Lane, Close, Wynd, Crescent, Gardens, Court, Way, Square.
- Tenement flat format `f/p`, ground floor `0`: e.g. `2/1, 45 Hamilton Street`.
  Other flats use `Flat 12, 3 Kelvin Court`.
- Odd numbers on the left travelling outward (away from the centre point),
  even on the right.
- No real Glasgow street layouts or Glasgow street-name lists.

## Review Focus

1. **Odd seed input** (text, negative, huge, empty). The seed is normalised
   to a uint32, and the same text always gives the same city. Test in
   Task 1.
2. **Loose or abbreviated search queries** (`45 hamilton st`, extra
   commas, `Flat 3`, no match). Abbreviations are normalised, and no match
   shows "No match" without throwing. Test in Task 14.
3. **Clicking water, road or empty ground.** The info panel clears and
   nothing throws. Test in Task 14.
4. **Extreme zoom or a resize mid-pan.** The camera clamps to
   0.05–60 m/px and the view stays inside the city plus a margin. Test in
   Task 13.
5. **Pressing "New city" while generation is running.** The old worker is
   terminated, and only the newest seed's city is ever displayed. Test in
   Task 13.

---

## File Structure

```
src/core/rng.ts          seeded PRNG, deriveSeed, seedFromInput
src/core/dmath.ts        deterministic sin/cos/atan2/exp/log/pow/hypot
src/core/hash.ts         fnv1a32, hashCity (canonical digest)
src/core/geom.ts         Vec2 ops, polyline, polygon, intersection, offset
src/core/spatial.ts      uniform-grid spatial index
src/core/noise.ts        deterministic value/gradient noise + fbm
src/model/types.ts       City data model, GENERATOR_VERSION
src/gen/terrain.ts       heightmap
src/gen/water.ts         river, tributaries, docks, canal, water graph
src/gen/roadgraph.ts     RoadGraph structure, add/split edges, crossings, connectivity
src/gen/centre.ts        centre point + central grid
src/gen/mainroads.ts     radials, ring routes
src/gen/rail.ts          termini, lines, stations, rail graph
src/gen/districts.ts     raster regions → districts, lean + type
src/gen/streets.ts       local street patterns per district type
src/gen/streetnet.ts     edges → named Street chains with direction
src/gen/names.ts         district + street naming
src/gen/plots.ts         frontage plots, building types, parks, shopping
src/gen/addressing.ts    numbering + historical gaps + sub-addresses
src/gen/units.ts         dwelling/business counts + calibration
src/gen/transfers.ts     station entrances, landings, footbridges
src/gen/city.ts          generateCity orchestrator
src/worker/genWorker.ts  worker entry
src/worker/client.ts     CityClient: start/cancel generation
src/map/camera.ts        Camera (pan/zoom/clamp, screen↔world)
src/map/style.ts         colours, widths per class
src/map/tiles.ts         TileCache + tile rasteriser
src/map/labels.ts        district/street/house-number labels
src/map/picking.ts       pick plot at world point
src/map/search.ts        SearchIndex
src/map/ui.ts            seed box, progress, info panel, search box
src/main.ts              wiring
index.html
tests/**/*.test.ts       Vitest unit tests
tests/e2e/map.e2e.mjs    Playwright Chromium script
tests/engines/quickjs.test.ts  cross-engine determinism
```

---

### Task 1: Scaffold, seeded RNG, deterministic maths, hashing

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`
  (placeholder), `.gitignore`, `src/core/rng.ts`, `src/core/dmath.ts`,
  `src/core/hash.ts`
- Test: `tests/core/rng.test.ts`, `tests/core/dmath.test.ts`,
  `tests/core/forbidden-math.test.ts`

**Interfaces:**
- Produces:
  - `type Rng = { next(): number /*[0,1)*/; int(lo: number, hi: number): number /*inclusive*/; range(lo: number, hi: number): number; pick<T>(a: readonly T[]): T; chance(p: number): boolean; weighted<T>(items: readonly [T, number][]): T }`
  - `makeRng(seed: number): Rng` (sfc32 seeded via splitmix32)
  - `deriveSeed(seed: number, label: string): number` (uint32)
  - `seedFromInput(input: string): number`
  - `dsin, dcos, datan2, dexp, dlog, dpow, dhypot` (all `(…number) => number`)
  - `fnv1a32(s: string, h?: number): number`
  - `hashNumbers(a: ArrayLike<number>, h?: number): number` (quantises each
    value to 1e-3 before hashing)

- [ ] **Step 1: Scaffold.** `npm init`, then install dev deps `typescript vite vitest quickjs-emscripten esbuild`. Scripts: `dev`, `build`, `test` (`vitest run`), `test:e2e` (`node tests/e2e/map.e2e.mjs`). Use `tsconfig` strict with `"target": "ES2022"`. Run `npx vitest run` and expect "No test files found".

- [ ] **Step 2: Write failing tests**

```ts
// tests/core/rng.test.ts
test('same seed same sequence', () => {
  const a = makeRng(42), b = makeRng(42);
  expect([...Array(100)].map(() => a.next())).toEqual([...Array(100)].map(() => b.next()));
});
test('next in [0,1) and int inclusive', () => {
  const r = makeRng(1);
  for (let i = 0; i < 10000; i++) { const v = r.next(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  const seen = new Set<number>(); for (let i = 0; i < 1000; i++) seen.add(r.int(3, 5));
  expect([...seen].sort()).toEqual([3, 4, 5]);
});
test('deriveSeed differs per label and is stable', () => {
  expect(deriveSeed(7, 'terrain')).toBe(deriveSeed(7, 'terrain'));
  expect(deriveSeed(7, 'terrain')).not.toBe(deriveSeed(7, 'water'));
});
test('seedFromInput normalises odd input', () => {   // Review Focus 1
  expect(seedFromInput('123')).toBe(123);
  for (const s of ['', '  ', '-5', '99999999999999', 'Glasgow!', '1.5'])
    { const v = seedFromInput(s); expect(Number.isInteger(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(2 ** 32); }
  expect(seedFromInput('Glasgow!')).toBe(seedFromInput('Glasgow!'));
  expect(seedFromInput(' 123 ')).toBe(123);
});
// tests/core/dmath.test.ts
test('dmath accurate to 1e-9 vs Math', () => {
  for (let x = -20; x <= 20; x += 0.0137) {
    expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-9);
    expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-9);
    expect(Math.abs(dexp(x / 4) - Math.exp(x / 4)) / Math.exp(x / 4)).toBeLessThan(1e-9);
  }
  for (const [y, x] of [[1,1],[-1,1],[1,-1],[-1,-1],[0,1],[0,-1],[1,0],[-1,0],[0,0]])
    expect(Math.abs(datan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-9);
  expect(Math.abs(dpow(2.5, 3.3) - Math.pow(2.5, 3.3))).toBeLessThan(1e-9);
});
// tests/core/forbidden-math.test.ts — scans src/core and src/gen (except dmath.ts)
test('no engine-dependent maths in generation code', () => {
  const bad = /Math\.(random|sin|cos|tan|asin|acos|atan|atan2|exp|log|log2|log10|pow|hypot|cbrt)\b|\bDate\b/;
  // read every .ts file under src/core and src/gen except src/core/dmath.ts; expect no line to match
});
```

- [ ] **Step 3: Run `npx vitest run` and expect it to FAIL (modules missing).**

- [ ] **Step 4: Implement.**
  - **dmath:** range-reduce sin/cos to `[-π/4, π/4]` using a two-part
    π/2 (Cody-Waite) and evaluate a minimax/Taylor polynomial. Only
    `+ - * /` is allowed.
  - **datan2:** reduce argument, then use a polynomial.
  - **dexp:** `2^k · poly(r)`.
  - **dlog:** split mantissa and exponent with a loop of halving/doubling,
    then use an atanh series.
  - **dpow:** `dexp(y·dlog(x))`, with an integer-exponent fast path.
  - **seedFromInput:** trim the input. If it matches `/^\d+$/` and is
    below 2³², return it as a number. Otherwise return `fnv1a32` of the
    trimmed string.

- [ ] **Step 5: Run `npx vitest run` and expect PASS.**

- [ ] **Step 6: Commit** `feat: scaffold project with deterministic rng, maths and hashing`.

---

### Task 2: Geometry, spatial index, noise

**Files:**
- Create: `src/core/geom.ts`, `src/core/spatial.ts`, `src/core/noise.ts`
- Test: `tests/core/geom.test.ts`, `tests/core/spatial.test.ts`,
  `tests/core/noise.test.ts`

**Interfaces:**
- Consumes: `makeRng`, `dsin/dcos`
- Produces:
  - `type Vec2 = { x: number; y: number }`
  - `add, sub, scale, dot, cross, len, dist, norm, perp(v)` (left
    perpendicular in y-south coordinates, i.e. `{x: v.y, y: -v.x}`), and
    `lerp`
  - `polylineLength(p: Vec2[]): number`
  - `pointAtChainage(p: Vec2[], s: number): { pt: Vec2; dir: Vec2 }`
  - `projectToPolyline(p: Vec2[], q: Vec2): { s: number; dist: number; side: -1 | 1 }`
    (side `+1` = left of travel direction)
  - `segIntersect(a1, a2, b1, b2): { t: number; u: number; pt: Vec2 } | null`
  - `polygonArea(poly: Vec2[]): number` (signed)
  - `pointInPolygon(q, poly): boolean`
  - `convexOverlap(a: Vec2[], b: Vec2[]): boolean` (SAT test)
  - `bbox(points): { minX; minY; maxX; maxY }`
  - `simplify(p: Vec2[], tol: number): Vec2[]`
  - `class SpatialGrid<T> { constructor(size: number, cell: number); insert(item: T, box: BBox): void; query(box: BBox): T[] /* deduped, insertion order */ }`
  - `makeNoise(seed: number): { noise2(x: number, y: number): number /*[-1,1]*/; fbm(x: number, y: number, octaves: number, lacunarity?: number, gain?: number): number }`

- [ ] **Step 1: Write failing tests.**
  - `projectToPolyline` returns side `+1` for a point left of travel
    direction. Example: polyline `(0,0)→(10,0)` travelling east, so left
    is north (y < 0). The point `(5,-2)` gives `{s:5, dist:2, side:1}`.
  - `segIntersect` handles crossing, parallel and touching segments.
  - `convexOverlap` is true for overlapping squares and false for squares
    1 cm apart.
  - `SpatialGrid.query` returns each item once, even when the item spans
    several cells.
  - `noise2` is in `[-1,1]`, repeats for the same seed, differs between
    seeds, and is continuous: `|n(x,y) - n(x+1e-4,y)| < 1e-2`.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.** Noise is integer-hash gradient noise (Perlin-style)
  on a lattice, using a quintic fade. Gradient directions come from a
  precomputed table built with `dsin`/`dcos` at module load.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: geometry, spatial grid and noise`.

---

### Task 3: Data model and terrain

**Files:**
- Create: `src/model/types.ts`, `src/gen/terrain.ts`
- Test: `tests/gen/terrain.test.ts`

**Interfaces:**
- Produces, in `types.ts` (later tasks fill these in):

```ts
export const GENERATOR_VERSION = 1;
export interface Terrain { size: number; cell: number; w: number; h: number; height: Float32Array; /* row-major, metres */ riverLineY: number[] /* per column x index: valley centre y */ }
export type RoadClass = 'motorway' | 'main' | 'local' | 'lane' | 'footpath';
export interface GNode { id: number; x: number; y: number }
export interface GEdge { id: number; a: number; b: number; pts: Vec2[] /* includes endpoints */; cls: RoadClass; width: number; bridge: boolean; streetId?: string }
export interface Graph { nodes: GNode[]; edges: GEdge[] }
export type WaterKind = 'river' | 'tributary' | 'canal' | 'dock';
export interface WaterBody { id: string; kind: WaterKind; centreline: Vec2[]; width: number[] /* per vertex */; polygon: Vec2[] }
export interface WaterNode { id: number; x: number; y: number; kind: 'landing' | 'lock' | 'junction' | 'end' }
export interface WaterEdge { id: number; a: number; b: number; pts: Vec2[]; kind: 'river' | 'canal' }
export interface RailNode { id: number; x: number; y: number; station?: { name: string; terminus: boolean } }
export interface RailEdge { id: number; a: number; b: number; pts: Vec2[]; bridge: boolean }
export type DistrictType = 'centre' | 'tenement' | 'terrace' | 'villa' | 'scheme' | 'estate' | 'industrial' | 'docks' | 'business_park';
export interface District { id: number; name: string; lean: 'business' | 'housing'; type: DistrictType; polygon: Vec2[]; cells: number[] /* raster cell ids */; area: number }
export interface Street { id: string; name: string; word: string; edgeIds: number[]; line: Vec2[] /* oriented outward from centre */; length: number; cls: RoadClass; districtId: number; scale: number /* metres per number per side */; skip13: boolean }
export type BuildingType = 'tenement' | 'terrace' | 'semi' | 'detached' | 'villa' | 'flats' | 'tower' | 'shop' | 'shop_with_flats' | 'office' | 'industrial' | 'warehouse' | 'school' | 'church' | 'station' | 'shopping_centre' | 'car_park' | 'gap_site';
export interface Address { street: string; number?: number; numberTo?: number; name?: string; subUnits?: string[] }
export interface Plot { id: string; streetId: string; side: 1 | -1; s0: number; s1: number /* frontage chainage */; footprint: Vec2[] /* 4 corners */; districtId: number; type: BuildingType; address: Address; dwellings: number; businessUnits: number; seed: number }
export interface OpenSpace { id: string; kind: 'park' | 'cemetery' | 'playing_field'; polygon: Vec2[]; name?: string }
export interface ShoppingArea { id: string; kind: 'hub' | 'high_street' | 'parade'; districtId: number; streetIds: string[]; name: string }
export interface Transfer { id: string; kind: 'station_entrance' | 'landing' | 'footbridge'; roadNode: number; railNode?: number; waterNode?: number }
export interface City { version: number; seed: number; size: number; centre: Vec2; terrain: Terrain; water: WaterBody[]; waterGraph: { nodes: WaterNode[]; edges: WaterEdge[] }; roads: Graph; rail: { nodes: RailNode[]; edges: RailEdge[] }; districts: District[]; streets: Street[]; plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[]; transfers: Transfer[]; stats: { dwellings: number; residents: number; businessUnits: number; plots: number; genMs: number } }
```

  - `generateTerrain(seed: number, size: number): Terrain`
  - `heightAt(t: Terrain, x: number, y: number): number` (bilinear)
  - `slopeAt(t, x, y): number` (rise over run)

- [ ] **Step 1: Write failing tests** with `size = 15000` and seed 1.
  - `cell === 25` and `w === 601`.
  - Heights lie in `[0, 160]`.
  - The mean height along `riverLineY` is lower than the mean height
    1.5 km north and south of it, by at least 20 m.
  - `riverLineY[x]` stays between `0.45·size` and `0.65·size`.
  - At least 30 local maxima exist that are elongated: drumlins. Test by
    comparing a ±300 m E-W height profile against the N-S profile at
    seeded drumlin centres. Expose `generateTerrain(...).debug?.drumlins`
    for this test only.
  - The result is deterministic: `hashNumbers(height)` matches between
    two runs.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **Valley line:** `riverLineY(x) = 0.55·size + 600·fbm(x/4000)`.
  - **Base height:** `20 + 90·smoothstep(0, 4000, |y − riverLineY|)`.
  - **Rolling ground:** add `25·fbm(x/1500, y/1500, 4)`.
  - **Drumlins:** add 40–70 Gaussian ellipses, each 600–1200 m long,
    250–450 m wide and 12–30 m high. Orient them at −20° ± 8° (WNW–ESE),
    and keep their centres more than 400 m from the valley line.
  - Clamp the result to `[0, 160]`.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: data model and terrain`.

---

### Task 4: Water: river, tributaries, docks, canal, water graph

**Files:**
- Create: `src/gen/water.ts`
- Test: `tests/gen/water.test.ts`

**Interfaces:**
- Consumes: `Terrain`, `heightAt`, geom, `makeRng`
- Produces:
  - `generateWater(seed: number, t: Terrain): { bodies: WaterBody[]; graph: { nodes: WaterNode[]; edges: WaterEdge[] }; isWater(x: number, y: number): boolean }`
  - `isWater` is backed by a 10 m raster mask.

- [ ] **Step 1: Write failing tests** with seed 1 at full size.
  - There is exactly one `river` body. It spans x from 0 to `size`, and
    its centreline stays within 300 m of `riverLineY`.
  - River width is 100–160 m in the middle third and 180–260 m in the
    western quarter.
  - There are 1–2 `tributary` bodies, each starting at least 2 km from the
    river and ending on the river centreline (within one width).
  - There are 2–4 `dock` bodies. All lie west of `0.35·size`, on the north
    bank, and each one touches the river polygon.
  - There is exactly one `canal`, 15–20 m wide. Its mean y is below
    `0.35·size` (it runs to the north). Its length is at least 8 km. One
    end lies within 50 m of the river.
  - `graph` is connected: BFS from node 0 reaches every node.
    - Every canal lock lies where the height change from the previous
      lock or end is at least 4 m.
    - Landings are at most 1.2 km apart along the canal and at most
      1.5 km apart along the river.
  - `isWater` is true at the river centreline and false at the centre of a
    1 km-north offset.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **River:** sample `riverLineY` every 50 m and add a small meander
    (`±80 m` fbm). Width ramps from 250 m (west) to 120 m (east).
  - **Tributaries:** trace downhill from a seeded source by gradient
    descent on terrain, with noise, until reaching the river.
  - **Docks:** rectangular basins (300–600 × 80–140 m) cut perpendicular
    into the north bank.
  - **Canal:** choose a contour height `h` equal to the median terrain
    height along `y = 0.25·size`. March east to west following a contour
    band of `h ± 8` m, stepping down in locks. At the west end, descend to
    the river by a lock flight.
  - **Polygons:** buffer each centreline by half its width.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: river, tributaries, docks, canal and water graph`.

---

### Task 5: Road graph, centre grid, main roads, crossings

**Files:**
- Create: `src/gen/roadgraph.ts`, `src/gen/centre.ts`, `src/gen/mainroads.ts`
- Test: `tests/gen/roadgraph.test.ts`, `tests/gen/mainroads.test.ts`

**Interfaces:**
- Consumes: Terrain, water output, geom, `SpatialGrid`
- Produces:
  - `class RoadGraph implements Graph`, with methods:
    - `addPolyline(pts: Vec2[], cls: RoadClass, width: number, opts?: { snap?: number }): number[]`
      returns the new edge ids. It snaps endpoints to existing nodes
      within `snap` (default 12 m) and splits existing edges at the
      intersections it creates.
    - `nearestNode(p: Vec2, maxDist: number): number | -1`
    - `markCrossings(isBarrier: (a: Vec2, b: Vec2) => boolean): void`
      splits edges at barrier boundaries and sets `bridge = true` on the
      crossing pieces.
    - `componentOf(nodeId: number): Set<number>`
    - `degree(nodeId: number): number`
    - `edgeIndex: SpatialGrid<number>`
  - `placeCentre(seed, t, water): { centre: Vec2; gridAngle: number; gridPolygon: Vec2[] }`
  - `buildCentreGrid(seed, t, centre, angle, g: RoadGraph): void`
  - `buildMainRoads(seed, t, water, centre, g: RoadGraph): { radials: number[][]; rings: number[][] }`
    returns edge ids per route.

- [ ] **Step 1: Write failing tests.**
  - **RoadGraph:** adding two crossing polylines yields a 4-way node at
    the intersection. Adding a polyline ending 5 m from a node snaps to
    it. `markCrossings` with a barrier strip marks exactly the inside
    piece as a bridge.
  - **Centre** (seed 1, full size):
    - the centre is north of the river by 500–1000 m;
    - `|centre.x − size/2| < 1500`;
    - the grid polygon is about 1.5 km square (each side 1300–1700 m);
    - no grid edge lies in water.
  - **Main roads:**
    - 8–12 radials;
    - each radial starts within 100 m of the grid polygon and ends within
      50 m of the city boundary;
    - radials' outward bearings are spread so that no two are within 18°;
    - at least 2 radials cross the river, and every river crossing edge
      is `bridge === true`;
    - 1–2 ring routes, each covering at least 120° of arc around the
      centre;
    - **connectivity:** every main-road node is in the centre node's
      component.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **Grid:** street spacing 110 m (along the grid axis) × 140 m. Rotate
    it by `gridAngle`, the local river bearing ± 5°. Drop about 5% of
    grid edges where slope exceeds 12%.
  - **Radials:** start from evenly spread bearings with ±10° jitter.
    Trace outward in 50 m steps. At each step choose the heading among
    `{−20°, −10°, 0, +10°, +20°}` relative to the target bearing that
    minimises `slope + 0.5·|heading deviation|`. Water is not avoidable
    for radials; they cross by bridge.
  - **Rings:** circular arcs at radii 2.5 km and 5.5 km, deformed by
    terrain. Each covers a seeded 150°–270° of arc and snaps to radials.
  - **Widths:** main 14 m, motorway 24 m, local 9 m, lane 5 m,
    footpath 3 m.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: road graph, centre grid and main roads`.

---

### Task 6: Railways and stations

**Files:**
- Create: `src/gen/rail.ts`
- Test: `tests/gen/rail.test.ts`

**Interfaces:**
- Consumes: terrain, water, centre grid polygon, `RoadGraph`
- Produces: `buildRail(seed, t, water, centre, gridPolygon, roads: RoadGraph): { nodes: RailNode[]; edges: RailEdge[]; corridor(x: number, y: number): boolean }`.
  It calls `roads.markCrossings` so that road crossings of the railway
  become bridges.

- [ ] **Step 1: Write failing tests** (seed 1, full size).
  - There are 2–3 termini, each within 150 m of the grid polygon edge.
  - There are 3–6 lines, each reaching the city boundary.
  - At least one line runs within 800 m of the river for 4 km or more.
  - At least one river crossing exists, and every rail edge crossing
    water is a bridge.
  - Stations are spaced 1.0–2.2 km apart along lines.
  - The rail graph is connected.
  - Every road edge intersecting a rail edge has a bridge piece at the
    crossing.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **Termini:** place them at the grid edge, north and south of the
    river and optionally east.
  - **Lines:** route each line outward using the same steered-march as
    the radials. Use a stronger slope penalty (railways hate gradients)
    and attraction to the valley.
  - **Cross-river link:** join the termini on opposite banks.
  - **Stations:** seed them along each line at 1.0–2.2 km spacing.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: railways and stations`.

---

### Task 7: Districts

**Files:**
- Create: `src/gen/districts.ts`
- Test: `tests/gen/districts.test.ts`

**Interfaces:**
- Consumes: terrain, water, roads (main/motorway only), rail, centre grid
  polygon
- Produces: `buildDistricts(seed, t, water, roads, rail, centre, gridPolygon): { districts: District[]; districtAt(x: number, y: number): number /* -1 for water */ }`.
  Districts have empty names; names are added in Task 9.

- [ ] **Step 1: Write failing tests** (seed 1, full size).
  - There are 40–80 districts. Every non-water cell belongs to exactly
    one district.
  - The district containing the centre is type `centre` and lean
    `business`.
  - Every district's area is 0.5–6 km², except `centre`.
  - Business-lean districts make up 20–35% of the area.
  - Distance pattern (measured from centroid to centre):
    - the mean distance of `tenement` districts is less than that of
      `terrace` and `villa` districts, which is less than that of
      `scheme`/`estate` districts;
    - every `docks` district touches a dock or the river west of
      `0.4·size`;
    - every `industrial` district lies within 600 m of the river or a
      railway.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **Raster:** 50 m cells (300×300). Barriers are main roads,
    motorways, the river, the canal and railways.
  - **Regions:** take 4-connected components. Merge regions under
    0.5 km² into their longest-shared-border neighbour. Split regions
    over 6 km² by seeded k-means on cells into ⌈area/3 km²⌉ pieces.
  - **Type by distance `d` from the centre:**
    - the grid region is `centre`;
    - `d < 3 km`: `tenement`, or `industrial` (p = 0.35 if near the
      river or rail);
    - `3–6 km`: `terrace` or `villa`. Pick `villa` with p = 0.5, raised
      on hillsides (mean slope > 6%). Use `industrial` or
      `business_park` (p = 0.2) next to rail;
    - `> 6 km`: `scheme` or `estate`, or `business_park` (p = 0.15) at a
      motorway or radial end.
  - **Docks:** regions touching dock bodies are `docks`.
  - **Polygon:** the traced outline of the cells, simplified to 10 m.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: districts with business/housing lean`.

---

### Task 8: Local streets per district type

**Files:**
- Create: `src/gen/streets.ts`
- Test: `tests/gen/streets.test.ts`

**Interfaces:**
- Consumes: districts, `districtAt`, terrain, water `isWater`, rail
  `corridor`, `RoadGraph`
- Produces: `buildLocalStreets(seed, t, districts, districtAt, isWater, railCorridor, roads: RoadGraph): void`.
  It adds `local`/`lane` edges in place.

- [ ] **Step 1: Write failing tests** (seed 1, size 6000 for speed, plus
  one full-size test marked with a 30 s timeout).
  - **Connectivity:** every node is in the centre node's component.
  - No local edge crosses water or the rail corridor, except where it is a
    bridge.
  - No local edge is shorter than 15 m.
  - Per-type character: compute the following per district type.

    | Type | Expected character |
    |---|---|
    | `tenement` | ≥ 70% of edge bearings within 10° of 2 dominant orthogonal bearings; mean block side 80–160 m |
    | `villa` | mean edge curvature (endpoint distance / polyline length) < 0.97 |
    | `estate` | ≥ 25% of nodes are dead ends (degree 1) |
    | `scheme` | at least one loop (cycle) per district |
    | `industrial`/`docks` | mean block side ≥ 180 m |

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.** Each pattern is clipped to the district raster
  mask and to non-barrier cells.
  - **`tenement`/`centre` infill:** a grid aligned to the nearest main
    road, 90 × 140 m.
  - **`terrace`:** a grid of 70 × 220 m with ±3° wobble.
  - **`villa`:** streamlines along contours (perpendicular to the terrain
    gradient), 120 m apart, joined by occasional cross streets.
  - **`scheme`:** a ring loop around the district plus crescents.
  - **`estate`:** a branching tree from 1–2 main-road access points,
    ending in cul-de-sacs 60–150 m long.
  - **`industrial`/`docks`/`business_park`:** a 250 m grid.
  - **Lanes:** back lanes (`lane`) behind `tenement` and `terrace` rows
    at p = 0.5.
  - **Joining:** add everything with `addPolyline` (snap 15 m). Drop
    fragments under 40 m. Join each disconnected component to the
    nearest node of the main component with a link road that crosses no
    barrier; if that's impossible, delete the component.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: local street patterns per district type`.

---

### Task 9: Named streets with direction, and naming

**Files:**
- Create: `src/gen/streetnet.ts`, `src/gen/names.ts`
- Test: `tests/gen/streetnet.test.ts`, `tests/gen/names.test.ts`

**Interfaces:**
- Consumes: `RoadGraph`, centre, districts, terrain
- Produces:
  - `assembleStreets(roads: RoadGraph, centre: Vec2, districtAt): Street[]`.
    Names are empty here. It sets `edge.streetId`, orients `line` from the
    end nearest the centre, and fills `scale`, `skip13` (later), `cls` and
    `districtId` (the district at the street's midpoint).
  - `nameDistricts(seed, districts): void`
  - `nameStreets(seed, streets, districts, t, landmarks: { kind: 'station' | 'canal' | 'river' | 'church' | 'park'; at: Vec2; name: string }[]): void`.
    Sets `name`, `word` and `id`, and resolves duplicates.
  - `normaliseStreetName(s: string): string` (shared with search): lower
    case, punctuation stripped, and abbreviations expanded: `st→street`,
    `rd→road`, `ave/av→avenue`, `dr→drive`, `cres→crescent`,
    `gdns→gardens`, `pl→place`, `ct→court`, `sq→square`, `ter/terr→terrace`.

- [ ] **Step 1: Write failing tests.**
  - **streetnet:** every non-footpath edge belongs to exactly one street.
    - Chains continue through junctions when the turn is under 30° and the
      class matches.
    - Main-road streets are split into sections of 1.5–4 km.
    - For every street, `dist(line[0], centre) <= dist(line.at(-1), centre)`.
  - **names:**
    - all district names are unique and 2 or more letters long;
    - every street has a name, and the full name `"<stem> <word>"` is
      unique city-wide;
    - `word` is in the allowed list;
    - every `Close` is a dead end (one endpoint of degree 1) under 250 m;
    - every `Crescent` has curvature under 0.85;
    - every `Brae` has a mean gradient of at least 6%;
    - main-road streets use only `Road`, `Street` or `Gate`;
    - at least 3% of streets take their stem from a district or landmark
      (`Station Road`, `Canal Street`, `<District> Road`);
    - no name appears on a denylist of real Glasgow street names. Ship a
      small denylist of 50 well-known ones in the test, for example:
      Sauchiehall, Buchanan, Argyle, Byres, Hope, Gordon, Bath, Renfield,
      Duke, Dumbarton, Paisley, Clarkston, Great Western, Maryhill,
      Gallowgate, Trongate, Dalmarnock, Pollokshaws.
  - **`normaliseStreetName('45 Hamilton St.')`** equals
    `'45 hamilton street'`.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **District names:** built from Scottish-flavoured components:
    - prefixes: Bal, Kil, Auch, Dal, Kin, Craig, Glen, Strath, Inver, Car,
      Ard, Ruther, Dun, …
    - suffixes: -ton, -side, -hill, -bank, -haugh, -muir, -burn, -field,
      -shaw, -lea, -park, -wood, -brae, -hall, …
    - also whole words: Port, Mill, Kirk, Cross, Wynd, …
  - **Street stems:** a pool of at least 300, drawn from surnames,
    Scottish place-like words, trees and nature, and history. Plus
    district names.
  - **Word choice:** decided by shape and context, in the order the tests
    imply.
  - **Numbering scale:** `scale` is 5 m per side for tenement, terrace and
    centre streets; 7 m for villa, scheme and estate; 12 m for business.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: assemble and name streets`.

---

### Task 10: Plots, building types, open spaces, shopping

**Files:**
- Create: `src/gen/plots.ts`
- Test: `tests/gen/plots.test.ts`

**Interfaces:**
- Consumes: streets, roads, districts, `districtAt`, water `isWater`, rail
  `corridor`, rail stations, `SpatialGrid`, `convexOverlap`
- Produces: `buildPlots(seed, ctx): { plots: Plot[]; openSpaces: OpenSpace[]; shopping: ShoppingArea[] }`.
  - `ctx` bundles the inputs above.
  - Plots come back without addresses (`address.street` is set, numbers
    are not).
  - `dwellings` and `businessUnits` are 0, `seed` is set, and `id` is
    temporary until Task 11.

- [ ] **Step 1: Write failing tests** (seed 1, size 6000 plus one full-size
  run).
  - No two plot footprints overlap. Check with `convexOverlap` via a
    spatial grid.
  - No footprint intersects water, the rail corridor, a road corridor
    (centreline ± width/2) or an open space.
  - Every plot's frontage midpoint lies within `width/2 + 12 m` of its
    street.
  - **Corners:** where two streets meet, any plot within 15 m of the
    junction belongs to the street with the higher class, ties going to
    the longer street.
  - Building type mix per district type (each rule is a share of plots):

    | District | Rule |
    |---|---|
    | `tenement` | ≥ 60% `tenement` |
    | `terrace` | ≥ 50% `terrace` |
    | `villa` | ≥ 50% `villa` or `detached` |
    | `scheme` | ≥ 50% `flats`, `tower` or `terrace` |
    | `estate` | ≥ 60% `semi` or `detached` |
    | business districts | ≥ 60% non-residential |

  - **Shopping:** exactly one `hub`, inside the centre district. It
    contains one `shopping_centre` plot with frontage of at least 150 m,
    plus at least 4 streets of `shop` and `shop_with_flats`.
  - At least 70% of districts have a `high_street` or `parade`.
  - Every station has a `station` plot within 80 m.
  - At least 1 park per 2 housing districts, each park at least 2 ha.
  - **Full size:** 150,000–250,000 plots.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **Open spaces first:** pick seeded blobs on the raster in housing
    districts and on steep ground.
  - **Then street frontages:** process streets in importance order (class,
    then length, descending; ties broken by id). For each side, walk the
    chainage from `s = corner clearance` to the end. Draw a type from the
    district profile (higher-street-class frontage and the high-street
    stretch override it). Place a quad of that type's width and depth,
    with its front at `width/2 + setback`. Reject it on collision and
    advance 2 m.
  - **Widths and depths (m):**

    | Type | Width | Depth |
    |---|---|---|
    | tenement | 14–18 | 18–22 |
    | terrace | 5–6.5 | 20–30 |
    | semi | 8–10 (pairs) | — |
    | detached | 14–20 | — |
    | villa | 25–40 | 40–60 |
    | flats | 25–40 | — |
    | tower | 35–45 (setback 20) | — |
    | shop | 6–9 | — |
    | office | 20–45 | — |
    | industrial | 40–80 | 50–80 |
    | warehouse | 60–110 | — |

  - **High street:** one per district. Choose the 400–900 m stretch of
    the district's main-road frontage nearest the district centroid.
  - **Hub:** the central grid block nearest the centre point is the
    `shopping_centre` (merged plot). Its 4–6 adjacent grid streets become
    shops.
  - **Schools:** about one per 2,500 estimated dwellings. **Churches:**
    about one per district.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: plots, building types, parks and shopping`.

---

### Task 10A: Motorways (added at the user's request)

**Files:**
- Create: `src/gen/motorways.ts`
- Modify: `src/gen/roadgraph.ts` (grade-separated add), the pipeline
  helpers, and the street, naming and plot stages, wherever they must skip
  motorways
- Test: `tests/gen/motorways.test.ts`

**Interfaces:**
- Produces:
  - `buildMotorways(seed, t, water, centre, gridPolygon, roads: RoadGraph): { routes: number[][] }`.
    Call it right after `buildMainRoads`, before rail.
  - `RoadGraph.addPolyline(..., { gradeSeparated: true })`: no nodes are
    created at crossings except at chosen interchange points, and crossed
    pieces of the motorway are marked as bridges.

- [ ] **Step 1: Write failing tests** (seed 1 at full size, seeds 2–3 as a
  loop).
  - **Routes:**
    - there is an inner motorway passing within 300–1000 m of the grid
      polygon on its west and north sides;
    - it crosses the river once, as a bridge;
    - both of its ends reach the city boundary;
    - there are 1–2 radial motorways reaching the boundary.
  - **Width and class:** every motorway edge is 24 m wide and has class
    `motorway`.
  - **Limited access:**
    - every node on a motorway with degree above 2 is an interchange;
    - interchanges join only motorway and main edges, and lie 1.2–3.5 km
      apart along each motorway;
    - no motorway node connects to a local, lane or footpath edge.
  - **No improper crossings:** a road or rail that crosses a motorway away
    from an interchange crosses as a bridge on the motorway edge, with no
    shared node.
  - **Connectivity:** the main network stays connected, and motorways are
    reachable from the centre node through interchanges.
  - **Downstream** (pipeline through plots at size 6000 and full size):
    - local streets never snap onto motorway nodes;
    - no plot fronts a motorway;
    - motorway streets are named `M<number>`, are unique, and are exempt
      from the word rules;
    - existing stage tests still pass. Re-tune only stated thresholds if
      they truly shift, and report any change.
- [ ] **Step 2: Run and expect FAIL.**
- [ ] **Step 3: Implement.**
  - Trace the inner motorway with the radial steering helper, offset
    around the grid on the west and north, crossing the river west of the
    grid.
  - Branch 1–2 radial motorways from it towards the south-west and/or
    north-east.
  - Add interchanges where the motorway meets main roads, honouring the
    1.2–3.5 km spacing; skip a crossing if it would make spacing too
    tight.
  - Make `markCrossings`/`markSpans` keep working.
- [ ] **Step 4: Run and expect PASS.** Full-size pipeline timing must not
  grow by more than 0.5 s.
- [ ] **Step 5: Commit** `feat: grade-separated motorways with interchanges`.

---

### Task 11: Addressing

**Files:**
- Create: `src/gen/addressing.ts`
- Test: `tests/gen/addressing.test.ts`

**Interfaces:**
- Consumes: `Street[]`, `Plot[]` (Task 10)
- Produces:
  - `assignAddresses(seed: number, streets: Street[], plots: Plot[]): void`
    sets `address.number`, `numberTo`, `name` and final `plot.id`. It sets
    `street.skip13`. Gap sites and car parks consume numbers but get no
    displayed number.
  - `formatAddress(p: Plot, unit?: string): string`.

**The numbering algorithm** (this decides the behaviour; tests pin it):

```
for each street, for side in {+1 (odd), -1 (even)}:
  plots on that side sorted by s0 ascending (ties by footprint x,y)
  blocks = runs of plots split wherever the gap between consecutive frontages > 12 m
  prev = 0 (last number used on this side)
  for each block:
    for each plot in block:
      pos = floor(plot.s0 / street.scale)                 // positional slot
      n   = side==+1 ? 2*pos+1 : 2*pos+2                  // parity from side
      n = max(n, prev+2)   // first plot: block restarts from its corner position;
                           // later plots: run on consecutively, but a plot sitting
                           // further along than the count implies skips numbers,
                           // so gaps appear inside a terrace too (the "no 444" case)
      if street.skip13 and n == 13: n += 2
      plot.address.number = n; prev = n
      if plot is merged (width > 1.8× its type's mean width, p=0.03 for terrace/tenement):
        plot.address.numberTo = n+2; prev = n+2
```

- **Historical gaps:** additionally, with p = 0.01 per residential plot,
  convert it to `gap_site` or `car_park`. It keeps its number slot (so
  `prev` advances) but has no displayed number.
- **skip13:** p = 0.08 per street.
- **Named buildings:** `shopping_centre`, `station`, `school`, `church`,
  `tower` and offices of 40 m or more get `address.name` from the name
  generator. Offices and towers keep their number too.
- **Plot IDs:** `` `${streetId}|${number ?? name}|${side}` ``. Gap sites
  use `` `${streetId}|gap${n}|${side}` ``.

- [ ] **Step 1: Write failing tests** (seed 1, size 6000, plus synthetic
  hand-built streets for exact cases).
  - **Synthetic, one straight street:** odd-side plots at s0 = 0, 6, 12
    with scale 5 give 1, 3, 5. A new block starting at s0 = 60 gives 25
    (pos 12 → 25 > 7).
  - **Synthetic gap:** even side, scale 5, block A has plots at s0 = 0
    and 6 (giving 2, 4), and block B starts at s0 = 21 (pos 4 → 10). So
    numbers 6 and 8 are unused. Check: 6 is not among the street's
    numbers, while 4 and 10 are.
  - **Synthetic gap inside one block:** even side, scale 5, a single
    block with plots at s0 = 0, 6, 12 and 23 gives 2, 4, 6, 10. Number 8
    is missing mid-terrace.
  - **City-wide:**
    - for every street, side `+1` numbers are all odd and side `−1` are
      all even;
    - numbers strictly ascend with `s0` on each side;
    - no full address string repeats;
    - every plot ID is unique;
    - at least 50% of streets longer than 300 m have at least one missing
      number between their minimum and maximum on some side;
    - some `numberTo` exists;
    - some `skip13` street exists that has 11 and 15 but no 13.
  - **Corner:** each corner plot (within 15 m of a junction) has an
    address on only one street.
  - **Stable IDs:** generate twice and get identical ID sets.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement** per the algorithm above.

- [ ] **Step 4: Run and expect PASS.**

- [ ] **Step 5: Commit** `feat: UK-style addressing with natural gaps`.

---

### Task 12: Units, transfers, pipeline, determinism and performance

**Files:**
- Create: `src/gen/units.ts`, `src/gen/transfers.ts`, `src/gen/city.ts`,
  `src/core/hash.ts` (add `hashCity`)
- Test: `tests/gen/units.test.ts`, `tests/gen/transfers.test.ts`,
  `tests/gen/city.test.ts`, `tests/engines/quickjs.test.ts`

**Interfaces:**
- Consumes: everything above
- Produces:
  - `assignUnits(seed, plots, targetResidents = 575_000, sizeFactor = (size/15000)²): void`
  - `subUnits(p: Plot): string[]` returns the flat labels:
    - tenement: `"0/1".."3/3"` (floors × doors);
    - flats and towers: `"Flat 1".."Flat N"`;
    - everything else: `[]`.

    `assignAddresses` stores these in `address.subUnits` via this
    function, called from `city.ts` after units are assigned.
  - `buildTransfers(seed, roads: RoadGraph, rail, waterGraph, water): Transfer[]`.
    Adds footpath edges to `roads`.
  - `generateCity(seed: number, opts?: { size?: number; onProgress?: (stage: string, frac: number) => void }): City`
  - `hashCity(c: City): number`: a canonical digest of nodes, edges,
    plots (`id`, footprint, type, address, units), districts and streets,
    in id order. `stats.genMs` is excluded.

- [ ] **Step 1: Write failing tests.**
  - **Units:**
    - each tenement has 3–5 floors and 2–3 doors per floor, and
      `subUnits` has length equal to `dwellings`, formatted `/^\d\/\d$/`;
    - terraces, semis and detached houses have 1 dwelling;
    - towers have 60–120 dwellings;
    - `shop_with_flats` has 1 business unit and 2–6 flats;
    - at full size, `residents = dwellings × 2.1` falls within 500k–650k
      for seeds 1, 2 and 3;
    - calibration only adjusts tenement floors (3–5), flats sizes (6–24)
      and tower sizes, and never makes a house hold more than one
      dwelling.
  - **Transfers:**
    - every station has a `station_entrance` transfer whose road node is
      within 150 m, linked by a footpath edge;
    - every water-graph `landing` has a `landing` transfer;
    - along the river, every 1.5 km stretch has a road bridge or
      footbridge;
    - after transfers, walking (all classes except motorway) connects
      every station entrance and landing to the centre node.
  - **City:**
    - `generateCity(1, {size: 4000})` run twice gives equal `hashCity`;
    - seeds 1 and 2 give different hashes;
    - progress stages are reported in order and end with
      `('done', 1)`;
    - `version === GENERATOR_VERSION`.
  - **Performance (full size, timeout 60 s):** `generateCity(1)` finishes
    in ≤ 12,000 ms in Node; log `stats`.
  - **Cross-engine:** bundle `src/gen/city.ts` with esbuild (IIFE,
    exposing `globalThis.gen`) and run it in `quickjs-emscripten` with
    `size: 3000`, seed 5. The resulting `hashCity` must equal the
    Node/V8 hash.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **`generateCity` order:** terrain → water → centre → grid → main
    roads → rail → districts → local streets → streets (assemble) →
    names → plots → addressing → units → subUnits → transfers → stats.
  - Each stage uses `deriveSeed(seed, '<stage>')`.
  - **Calibration:** compute residents. While they fall outside ±5% of
    the target, step tenement floor counts and flats/tower sizes up or
    down using a seeded order (at most 10 passes).

- [ ] **Step 4: Run `npx vitest run` and expect all PASS.** If the
  performance test fails, profile the slow stages and fix them before
  continuing. Do not raise the limit.

- [ ] **Step 5: Commit** `feat: units, transfers and full city pipeline`.

---

### Task 13: Worker, camera, tiled map rendering

**Files:**
- Create: `src/worker/genWorker.ts`, `src/worker/client.ts`,
  `src/map/camera.ts`, `src/map/style.ts`, `src/map/tiles.ts`,
  `src/main.ts`, `index.html`
- Test: `tests/map/camera.test.ts`, `tests/worker/client.test.ts`,
  `tests/map/tiles.test.ts`

**Interfaces:**
- Consumes: `generateCity`, `City`
- Produces:
  - **Worker messages:**
    - in: `{ type: 'generate', seed: number, size: number, jobId: number }`
    - out: `{ type: 'progress', jobId, stage, frac }` and
      `{ type: 'city', jobId, city }`
  - `class CityClient { constructor(makeWorker: () => WorkerLike); generate(seed: number, size: number, onProgress): Promise<City> }`.
    A new `generate` call terminates any in-flight worker and rejects the
    old promise with `'superseded'`.
  - `class Camera { cx; cy; mpp /* metres per pixel */; w; h; constructor(size: number); resize(w, h); panBy(dxPx, dyPx); zoomAt(factor, sxPx, syPx); toWorld(sx, sy): Vec2; toScreen(x, y): Vec2; zoomLevel(): number /* tile z */; flyTo(p: Vec2, mpp: number): void }`
    - The camera clamps `mpp` to `[0.05, 60]`.
    - It clamps the centre to `[-0.1·size, 1.1·size]`.
  - `class TileCache { constructor(city: City, tileSize = 256, maxTiles = 512); get(z: number, tx: number, ty: number): CanvasImageSource | null /* null until rendered */; renderPending(budgetMs: number): number }`.
    - Tile z covers `size / 2^z` metres.
    - Valid z runs from 0 to 9.
    - Rendering order: land (hillshade), open spaces, water, rail, roads
      (by class, bridges outlined), plot footprints tinted by lean.
      Footprints appear only at z ≥ 5.
  - `style.ts`:

    | Element | Colour or setting |
    |---|---|
    | water | `#a9cbe6` |
    | park | `#c8e0b4` |
    | land | `#f2efe6` |
    | housing plot | `#e6d3b8` |
    | business plot | `#cfd5df` |
    | shopping | `#f0c9a6` |
    | rail | `#555`, dashed |
    | main road | `#fff` with `#c9b48a` casing |
    | motorway | `#e8a66b` |

- [ ] **Step 1: Write failing tests.**
  - **Camera:** `toWorld(toScreen(p))` equals `p`.
  - **Camera:** `zoomAt` keeps the world point under the cursor fixed.
  - **Camera (Review Focus 4):** zooming in 1,000× clamps `mpp` to
    0.05. Panning far beyond the edge clamps the centre within
    `[-0.1·size, 1.1·size]`. Calling `resize(0, 0)` then `resize(800, 600)`
    leaves the camera valid (no NaN).
  - **CityClient (Review Focus 5):** with a fake worker, calling
    `generate(1)` then `generate(2)` before the first finishes terminates
    worker 1. The first promise rejects with `'superseded'`, and only the
    seed-2 city resolves.
  - **Tiles:** with `size: 3000` and an `OffscreenCanvas` stub,
    `renderPending` renders the requested tiles within budget. `get`
    returns null and then an image. Eviction keeps no more than
    `maxTiles` tiles.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement.**
  - **`main.ts`:** read `?seed=&size=` from the URL (seed defaults to 1,
    size to 15000).
  - Start `CityClient` with the Vite worker
    (`new Worker(new URL('./worker/genWorker.ts', import.meta.url), { type: 'module' })`).
  - Show a progress bar.
  - Use a `requestAnimationFrame` loop. Draw the tiles visible at
    `zoomLevel()` and fall back to the parent tile, scaled, while a tile
    is pending. Call `renderPending(6)`.
  - Mouse drag pans, the wheel zooms at the cursor, and touch pinch
    zooms.
  - Set `window.__cityReady = true` once the first frame has drawn.

- [ ] **Step 4: Run tests and expect PASS.** Run `npm run dev` and load it
  in Chromium via a quick Playwright script. Confirm the city is visible
  with no console errors. Pan and zoom at full size should hold ≥ 50 fps,
  measured over a 3 s scripted pan by counting rAF frames.

- [ ] **Step 5: Commit** `feat: worker generation and tiled map rendering`.

---

### Task 14: Labels, picking, info panel, search, seed UI, end-to-end

**Files:**
- Create: `src/map/labels.ts`, `src/map/picking.ts`, `src/map/search.ts`,
  `src/map/ui.ts`, `tests/e2e/map.e2e.mjs`
- Modify: `src/main.ts`, `index.html`
- Test: `tests/map/picking.test.ts`, `tests/map/search.test.ts`

**Interfaces:**
- Consumes: `City`, `Camera`, `formatAddress`, `normaliseStreetName`,
  `subUnits`
- Produces:
  - `drawLabels(ctx: CanvasRenderingContext2D, city: City, cam: Camera): void`.
    Visibility by zoom level:
    - district names at z ≤ 4;
    - main street names at z ≥ 3, local street names at z ≥ 5, drawn
      along the street at its longest straight segment, upright, without
      collisions (greedy box rejection);
    - house numbers at z ≥ 8, on the plot frontage (`12–14` for merged
      plots).
  - `makePicker(city: City): (p: Vec2) => Plot | null` (spatial grid
    lookup with `pointInPolygon`)
  - `class SearchIndex { constructor(city: City); search(q: string, limit = 8): { label: string; at: Vec2; plotId?: string; streetId?: string }[] }`.
    Accepted forms:
    - `"<street>"`
    - `"<n> <street>"`
    - `"<f>/<p>, <n> <street>"` or `"<f>/<p> <n> <street>"`
    - `"flat <k>, <n> <street>"`
    - `"<building name>"`
    - `"<district>"`

    Matching is case- and punctuation-insensitive with abbreviations
    expanded. An exact match ranks first, then prefix matches.
  - **UI:**
    - a seed text box and a **New city** button. These call
      `seedFromInput`, update the URL, and regenerate;
    - a search box with a dropdown that flies the camera to the result
      (`mpp` 0.3 for a plot, fit-to-street for a street);
    - an info panel for a clicked plot showing:
      - the formatted address or addresses, with the sub-unit list
        collapsed if longer than 6;
      - building type;
      - district name and lean;
      - dwellings and business units;
    - a stats line showing residents, dwellings, plots and generation
      time.

- [ ] **Step 1: Write failing tests.**
  - **Picking:** the centre of a known plot's footprint returns that plot.
    A point on the river centreline, on a road centreline, and outside
    the city each return `null` (Review Focus 3).
  - **Search** (Review Focus 2):
    - `'45 hamilton st'` finds `45 Hamilton Street` when it exists;
      choose any real generated address from the seed-1 size-4000 city
      and lowercase/abbreviate it;
    - `'2/1, 45 …'` and `'2/1 45 …'` both resolve to that tenement plot;
    - `'Flat 3, 3 X Court'` resolves;
    - `',,,'`, `''` and `'zzzz qqq'` return `[]` without throwing;
    - a district name returns the district centroid.

- [ ] **Step 2: Run and expect FAIL.**

- [ ] **Step 3: Implement**, then wire it into `main.ts`. A click with less
  than 4 px of movement counts as a pick. A pick on nothing clears the
  panel.

- [ ] **Step 4: Run tests and expect PASS.**

- [ ] **Step 5: Write `tests/e2e/map.e2e.mjs`.**
  - Start `vite preview` on a free port after `vite build`.
  - Launch Chromium with `require('playwright')`.
  - Open `?seed=7&size=4000` and wait for `window.__cityReady`.
  - Assert no console errors.
  - Assert the canvas has more than 4 distinct colours in a 50 × 50
    sample grid.
  - Type the first address returned by
    `window.__debug.sampleAddress()` into search and press Enter. Assert
    the info panel shows that address.
  - Click empty water at the river centre and assert the panel is cleared.
  - Enter seed `8` and click **New city**. Assert the URL contains
    `seed=8` and the stats line changes.
  - Take a deviceScaleFactor 2 screenshot to
    `docs/screenshots/seed7.png`.

- [ ] **Step 6: Run `npm test && npm run test:e2e` and expect all PASS.**
  Then visually check a full-size screenshot (`?seed=1`) at whole-city and
  street zoom:
  - the river, northern canal, central grid and radials are visible;
  - house numbers are readable at z9.

- [ ] **Step 7: Commit** `feat: labels, picking, search and seed UI with e2e test`.
