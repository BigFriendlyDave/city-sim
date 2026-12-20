# Street View Slice 1 (Outdoors, Stepping) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Drop to eye level anywhere on a street, look around a 3D scene built from the city data, and step about 10 m at a
time along the streets. Then return to the map at the same spot.

**Architecture:** Two parts.
- **`src/street/` (pure and deterministic):** turns (city, a point) into a viewpoint, the steps available from it, and
  a plain-data `Scene` of everything within 250 m: buildings with their looks, roads, water, rail and tram lines, stops
  and the ground.
- **The page (`src/map/street3d.ts`, `src/map/streetview.ts`):** turns a `Scene` into three.js meshes and runs the
  view: drag to look, click an arrow to step, and the "Map" button.

The page already holds the whole `City` (the worker posts it), so the scene is built in the page. Nothing new goes to
or from the worker. This is a change from the spec's approach A, which said "built in the worker": the worker holds
nothing the page lacks, and a 250 m scene is small.

**Tech Stack:**
- TypeScript strict, Vitest, Vite, Playwright e2e (`npm run build && npm run test:e2e` prints "e2e OK").
- New dependency `three` (0.187) and `@types/three`. It is loaded with a dynamic `import()` so the map's first load
  does not grow.

**Spec:** `docs/superpowers/specs/2026-12-20-street-view-design.md`

## Global Constraints

- **Determinism:** `src/street` follows the same rules as `src/gen` and `src/homes`:
  - trig only via `src/core/dmath` (`Math.sqrt` is fine);
  - no `Math.random`, no `Date`, no `process.env`;
  - seeded rng only, and every sort a total order.

  Add `src/street` to `tests/core/forbidden-math.test.ts`. `src/map/street3d.ts` and `src/map/streetview.ts` hold the
  three.js code and are exempt; they must not decide any look detail.
- **Look seed per plot:** `makeRng((plot.seed ^ deriveSeed(city.seed, 'street')) >>> 0)`.
- **Nothing stored:** `GENERATOR_VERSION` and the city/population hashes do not change. `src/map` and `src/street`
  must not import `src/gen/transit`, the register, `people/query`, `homes/query` or `homes/plan` as values; extend
  `tests/map/imports.test.ts` to cover `src/street` too.
- **Scene radius:** 250 m around the viewer. Eye height is 1.7 m above the ground. A step is 10 m.
- **Speed:** `buildScene` takes under 150 ms (median of 20 viewpoints, seed 1 at 15000, Node). A step in the browser
  takes under 1 s from click to new frame.
- **No real names:** no real firms, famous people or real Glasgow names in any text drawn (signs use existing
  street and business names, which are already checked).
- **Map agreement:** every station, tram or bus stop, bridge, river or canal within 250 m on the map appears in the
  scene at the same x, y.

## Review Focus

1. **A click where there is no street** (a park, the river, outside the city): snap to the nearest road within 150 m;
   otherwise the page says "No street near here" and stays on the map. Test in Task 1.
2. **Steep ground on drumlins:** buildings stand on the ground at their lowest corner, with a plinth up to the
   highest, so none float or sink. The eye follows the ground. Test in Task 2.
3. **Bridges:** standing or stepping on a bridge puts the eye at deck height, not at the water. Deck height is the
   higher of the two end heights. Tests in Tasks 1 and 2.
4. **Dead ends and the city edge:** a cul-de-sac end offers only the way back. A step never leaves the road graph.
   Test in Task 1.
5. **No WebGL, or a new city while in street view:** without WebGL, the page says "Street view needs WebGL" and
   stays on the map. A new seed closes street view. Tests in Task 4 (e2e).

---

### Task 1: Viewpoints and steps

**Files:**
- Create: `src/street/types.ts`, `src/street/walk.ts`
- Modify: `tests/core/forbidden-math.test.ts` (add `src/street`)
- Test: `tests/street/walk.test.ts`

**Interfaces:**
- Produces (`src/street/types.ts`):
  ```ts
  export interface Viewpoint { pos: Vec2; z: number /* eye height above sea level: ground or deck + 1.7 */; edgeId: number;
    s: number /* metres along the edge from node a */; heading: number /* radians, 0 = +x, counter-clockwise */ }
  export interface Step { to: Viewpoint; heading: number; streetName: string | null }
  export interface PlaceLabel { street: string | null; left: string | null; right: string | null /* "1–15", or null */ }
  ```
- Produces (`src/street/walk.ts`):
  - `viewpointAt(city: City, p: Vec2, maxDist?: number /* 150 */): Viewpoint | null`: snaps to the nearest point on
    any road edge, facing along it.
  - `viewpointFacing(city: City, plot: Plot): Viewpoint | null`: on the street in front of the plot's front edge
    (footprint corners 0→1), facing the building.
  - `stepsFrom(city: City, vp: Viewpoint): Step[]`
  - `placeLabel(city: City, vp: Viewpoint): PlaceLabel`

- [ ] **Step 1: Write the failing tests** (seed 2 at 3000 and seed 1 at 15000):
  - `viewpointAt` on a point 5 m off a street lands on that street, with `|pos − nearest edge point| < 0.01`.
  - A point in the middle of the river, more than 150 m from any road, gives `null`.
  - Mid-edge, `stepsFrom` gives exactly 2 steps, about 10 m each way (±0.5 m along the edge), with opposite headings.
  - Within 10 m of a junction node of degree k, it gives k steps (one onto each edge leaving it).
  - At a dead-end node, a viewpoint within 10 m of its end gives exactly 1 step.
  - Stepping 100 times forward from any start (taking step 0 each time) never throws, and every `to` is on an edge
    of `city.roads`.
  - On a `bridge` edge, `z` = max(heightAt(a), heightAt(b)) + 1.7. Elsewhere it is `heightAt(pos) + 1.7`.
  - `viewpointFacing(plot)`: the distance to the front edge's midpoint is under 15 m, and the heading points at the
    footprint centroid within 0.2 rad.
  - `placeLabel` gives the street name, and number ranges built from the plots on each side within 30 m.
  - Determinism: the same inputs give equal results (`toEqual`).
- [ ] **Step 2: Run** `npx vitest run tests/street/walk.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** Use a `SpatialGrid` over road edge segments, built once per city and cached in a
  `WeakMap<City, …>`.
- [ ] **Step 4: Run.** Expected: PASS. `npx tsc --noEmit` is clean.
- [ ] **Step 5: Commit.**

### Task 2: The scene and building looks

**Files:**
- Create: `src/street/looks.ts` (building type → storeys, storey height, roof, palette, windows, doors, sign),
  `src/street/scene.ts`
- Test: `tests/street/scene.test.ts`

**Interfaces:**
- Consumes: `Viewpoint` from Task 1.
- Produces (`src/street/types.ts`):
  ```ts
  export type Roof = 'flat' | 'pitched' | 'hipped';
  export interface SceneBuilding { plotId: string; footprint: Vec2[]; base: number /* ground at lowest corner */;
    plinth: number /* highest corner − base */; height: number; storeys: number; roof: Roof; wall: string /* #rrggbb */;
    roofColour: string; windows: { perStorey: number }; doors: { at: Vec2; label: string /* house or close number */ }[];
    sign: string | null /* business name on a shop front */ }
  export interface SceneRoad { pts: Vec2[]; z: number[]; width: number; pavement: number; bridge: boolean; name: string | null }
  export interface SceneLine { kind: 'rail' | 'tram'; pts: Vec2[]; z: number[] }
  export interface SceneMarker { kind: 'station' | 'tram_stop' | 'bus_stop' | 'street_sign'; at: Vec2; z: number; text: string }
  export interface SceneWater { polygon: Vec2[]; level: number }
  export interface Scene { centre: Vec2; radius: number; ground: { x0: number; y0: number; step: number; n: number; z: Float32Array };
    buildings: SceneBuilding[]; roads: SceneRoad[]; lines: SceneLine[]; water: SceneWater[]; markers: SceneMarker[] }
  ```
- Produces (`src/street/scene.ts`): `buildScene(city: City, vp: Viewpoint, radius?: number /* 250 */): Scene`
- Produces (`src/street/looks.ts`): `lookOf(city: City, plot: Plot): Omit<SceneBuilding, 'footprint' | 'base' | 'plinth' | 'plotId'> | null`
  (null for `gap_site` and `car_park` without a building). Storeys by type:
  - `tenement`: 3–4. `terrace`, `semi`, `detached`: 2. `villa`: 2–3. `flats`: 4–6. `tower`: 12–20.
  - `office`: 4–8. `shop`: 1–2. `shop_with_flats`: 3–4. `halls`: 4–6.
  - Others: the builder's call, 1–6.

  Tenement walls come from red (`#9c4a3a`-ish) or blond (`#c9a46a`-ish) sandstone palettes. Houses and villas get
  pitched or hipped roofs. Towers, offices and flats get flat roofs.

- [ ] **Step 1: Write the failing tests** (seed 1 at 15000; 20 viewpoints from `viewpointAt` at seeded points near
  plots):
  - Every building's footprint centroid is within `radius + 30` of the viewpoint, and every plot with a look whose
    centroid is within `radius − 30` is present.
  - `gap_site` plots give no building.
  - Over all tenements in the 20 scenes: storeys are in 3–4, and both palettes occur.
  - Every `shop` or `shop_with_flats` with a business has `sign` equal to one of that plot's business names.
  - Steep ground:
    - `base` equals the min of `heightAt` over the footprint corners.
    - `plinth` equals max − min (to 1e-6).
    - A test viewpoint on the steepest street within the 20 has some building with `plinth > 1`.
  - Map agreement: every rail station node, every `city.transit` stop and every water body within `radius − 10` of
    the viewpoint has a marker or water entry at the same x, y (to 0.01 m).
  - Bridges: every road whose source edge is a `bridge` has `z` above the water level beneath it.
  - Determinism and order: building the same scene twice gives `toEqual`, including after building other scenes in
    between.
  - Cost: the median `buildScene` over the 20 viewpoints is under 150 ms; log it.
- [ ] **Step 2: Run** `npx vitest run tests/street/scene.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Gather plots with the map's existing plot grid if one is exported; otherwise use a `SpatialGrid` cached per city.
  - Make the ground grid at 10 m spacing over the scene square.
  - Take the rail lines from `city.rail.edges`, and the tram lines from the `city.transit` tram routes. Scene code
    must read `city.transit` data only; it must not import `src/gen/transit`.
- [ ] **Step 4: Run.** Expected: PASS. `npx tsc --noEmit` is clean.
- [ ] **Step 5: Commit.**

### Task 3: Drawing the scene with three.js

**Files:**
- Modify: `package.json` (add `three`, `@types/three`)
- Create: `src/map/street3d.ts`
- Modify: `tests/map/imports.test.ts` (scan `src/street` too)
- Test: `tests/map/street3d.test.ts`

**Interfaces:**
- Consumes: `Scene` from Task 2.
- Produces: `sceneToObject(THREE: typeof import('three'), scene: Scene): import('three').Group`. Every mesh carries
  `userData.kind` (one of 'building', 'road', 'line', 'water', 'ground', 'marker') and, for buildings,
  `userData.plotId`. Also produces a canvas-drawn texture helper for window rows and for sign text.

- [ ] **Step 1: Write the failing tests** (Node, no WebGL; three.js builds geometry without a renderer):
  - For a scene with N buildings, the group has N meshes with `kind === 'building'`, and their bounding boxes match
    the footprints (±0.01 m) and `base`…`base + plinth + height`.
  - Pitched roofs reach above the wall tops; flat roofs do not.
  - Every road and line mesh lies within the scene square.
  - Marker text appears in a mesh's `userData.text` (signs are canvas textures in the browser; in Node the text is
    kept in `userData` and drawing is skipped when there is no `document`).
- [ ] **Step 2: Run** `npx vitest run tests/map/street3d.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Use extruded footprints for walls.
  - Add windows as a repeating texture keyed by storeys and `perStorey`.
  - Use the same few materials across buildings, keyed by colour, so a scene costs few draw calls.
- [ ] **Step 4: Run.** Expected: PASS. `npx tsc --noEmit` is clean.
- [ ] **Step 5: Commit.**

### Task 4: The street view on the page

**Files:**
- Create: `src/map/streetview.ts`
- Modify: `src/main.ts`, `src/map/ui.ts` (the toolbar button and the building-panel link), `index.html` (CSS),
  `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: Task 1 (`viewpointAt`, `viewpointFacing`, `stepsFrom`, `placeLabel`), Task 2 (`buildScene`), Task 3
  (`sceneToObject`).
- Produces: `openStreetView(city: City, vp: Viewpoint, onClose: (at: Vec2) => void): { close(): void }`. It loads
  `three` with a dynamic `import()`.

The behaviour, in the spec's terms:
- **A "Street view" toolbar button** arms a one-shot pick: the next map click calls `viewpointAt`. If that gives null,
  show "No street near here".
- **A building panel's "Street view" link** uses `viewpointFacing`.
- **The view:**
  - It fills the map area and uses a perspective camera at `vp.z`.
  - Drag, and the arrow keys, turn the view (tilt is clamped to ±60°).
  - Arrows are drawn on the road for each `Step`. Clicking one (or pressing ↑ for the step nearest the current
    heading) moves there and rebuilds the scene.
  - The label shows the `placeLabel`.
  - A "Map" button and Escape close the view and centre the map on the last viewpoint.
  - A new city closes it.
  - When WebGL is missing, show "Street view needs WebGL".

- [ ] **Step 1: Write the failing e2e** (seed 4 at 4000, as the existing e2e):
  - The toolbar button exists. Clicking it, then clicking a street, opens `#streetview` with a canvas.
  - The label names a street.
  - There are at least 2 step arrows. Clicking one changes the label's numbers or position (check via
    `window.__debug.streetView.vp`).
  - The building panel's "Street view" opens facing that building, and the plot's id is among the drawn buildings
    (`__debug.streetView.plotIds`).
  - Clicking the river, far from any road, shows "No street near here".
  - "Map" closes the view, and the map is centred within 20 m of the last viewpoint.
  - A new seed closes it.
  - Save the screenshot `streetview.png` to the scratchpad at deviceScaleFactor 2.
- [ ] **Step 2: Run** `npm run build && npm run test:e2e`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the e2e ("e2e OK"), `npx tsc --noEmit`, and the full suite alone. All must be green. Check
  that the first-load bundle grew by under 5 KB (three.js sits in its own chunk).
- [ ] **Step 5: Commit.**
