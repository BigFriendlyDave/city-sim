# City Generator & Map — Design (Project 1 of 4)

Date: 2026-12-08

## Why this exists

The end goal is a detective-style game set in an invented city. The player
starts out knowing one person and follows connections (family, workmates,
neighbours, clues found in homes) until they reach the person in charge.
Midwinter II's "work your way up the network" structure is the inspiration
for that mechanic. The city, people and story are original.

The city is the stage for that hunt, so it has to feel like a real place you
can navigate: a real-feeling layout, real-feeling addresses, and enough
residents that the network is hidden in a crowd.

The overall work is four projects, built in order:

1. **City generator and map (this document):** terrain, water, transport,
   districts, plots and addresses, shown top-down.
2. **Population and homes:** a floor plan for every home and a household for
   every home, both generated on demand from seeds.
3. **Street view:** drop to ground level anywhere and look around in 3D.
4. **The game:** the hidden network, leads, travel and clues.

Travel is expected to matter in project 4: you get places by foot, car,
train or canal boat, and that takes game time. So the transport network in
this project has to be a real, connected network that can route journeys,
not just lines drawn on a map.

## Goals

- Generate a 15 km × 15 km city from a single seed number. The same seed
  always gives the same city: every road, name, plot and house number.
- Give it Glasgow's character without copying Glasgow:
  - a hilly, drumlin-dotted landscape;
  - a main river running roughly west to east just south of the centre,
    with docks downstream and one or two smaller tributaries;
  - a grid-planned city centre of about 1.5 km;
  - main radial roads running out from the centre like spokes;
  - irregular patches of local streets between the radials;
  - railways coming into termini at the edge of the centre, with suburban
    lines following the river and the valleys;
  - a canal looping around the north side, following the contours.
- Every district leans towards either business or housing:
  - business near the centre, along the river and beside the railways;
  - residential further out. Tenements sit close in, villas and terraces
    in the middle ring, and housing schemes and estates (with cul-de-sacs)
    on the edge.
- Shopping: one large shopping hub in the central grid, plus a number of
  local high streets and shopping parades, about one per district.
- Every district and every street has a name. Names are invented but
  plausible, in a Scottish style. Street words fit the road's shape and
  setting: a Close or Wynd is short or a dead end, a Crescent curves, a
  Gardens is a residential row. Other words used: Road, Street, Avenue,
  Drive, Terrace, Place, Gate, Brae, Lane. Some streets take their name
  from their district or a landmark (Canal Street, Mill Brae, Station Road).
- Every building plot has a UK-style address, following the addressing
  rules below.
- Every plot carries a building type and a count of dwellings or business
  units. Project 2 fills those in, but its population totals come from
  here. The target is roughly 650,000 to 800,000 residents (raised from
  500,000–650,000 during the build: the 225 km² city holds more homes than
  first estimated, and Glasgow's density over this area gives about 800,000).
- A top-down map in the browser that pans and zooms smoothly from the whole
  city down to individual plots. Clicking a plot shows its address,
  building type, district and unit count.

## Addressing rules (agreed with the user)

- **Direction:** every street is numbered starting from the end nearest a
  fixed city centre point (a defined spot in the central grid), ascending
  outward.
- **Sides:** odd numbers on one side, even on the other. Use the British
  convention: odd on the left as you travel outward.
- **Numbers follow distance, not house count.** Each street has a numbering
  scale (for example one number per ~5 m of frontage per side; it can vary
  by street type). A plot's number comes from where it sits along the
  street. Each block starts from its corner position, so numbers that
  don't land on a plot are simply never used. Gaps therefore appear
  naturally: a terrace can be missing No. 444 with no special handling,
  and the two sides of a road drift out of step.
- **Historical gaps:** additionally, seeded at a low rate:
  - merged plots (No. 12–14);
  - demolished plots that are now car parks or gap sites (the number is
    not used);
  - the occasional street that skips 13.
- **Corners:** a corner building belongs to one street, normally the more
  important one. The other street's numbering skips past it.
- **Tenements:** one street number per close (common entrance). Flats are
  addressed Glasgow-style by floor and position: `2/1, 45 Hamilton
  Street` means second floor, first door. The ground floor is 0.
- **Other flats** (modern blocks, towers): `Flat 12, 3 Kelvin Court`
  style.
- **Named buildings:** large buildings can carry a name as well as, or
  instead of, a number (e.g. `Wharf House`, the shopping centre).
- **Postcodes are a non-goal** for now. Districts serve that purpose.

## Non-goals (for this project)

- Interiors, floor plans and residents (project 2). Only unit counts here.
- 3D or street-level views (project 3).
- Gameplay, time passing, routing UI or travel (project 4). The network
  must be routable, but no route-finding is built here.
- Traffic or economic simulation. The city is generated, not simulated
  over time.
- Recreating Glasgow or any real place: no real street layouts and no list
  of real Glasgow street names.

## Anti-goals (would be a failure even if it "works")

- A city that reads as a uniform grid or random noise rather than a place
  with a centre, spokes, districts and a history.
- Addresses that look computer-generated: every street numbered 1, 2, 3 …
  with no gaps, numbers increasing towards the centre, or names that
  don't fit the road ("Pine Close" being a 3 km dual carriageway).
- Disconnected transport: roads that dead-end into rivers without a
  bridge, railways with no stations, islands you can't reach.
- A design that can't grow into projects 2 to 4. That means stored
  per-house detail instead of seeds, or a renderer that can't cope with
  every building drawn.

## Constraints

- Runs entirely in a web browser. No server needed beyond static file
  hosting.
- TypeScript. One codebase shared by all four projects.
- Deterministic: a seeded random number generator only (never
  `Math.random`). Generation order must be stable, so changing one
  generator stage doesn't silently reshuffle unrelated stages; give each
  stage its own sub-seed derived from the city seed.
- **Same city on every machine (my call).** A seed must produce an
  identical city on any modern browser, so seeds can be shared and saves
  moved between devices. Generation code must not use engine-dependent
  maths (`Math.sin/cos/exp/pow/atan2` etc.). Use our own deterministic
  implementations, or integer/fixed-point maths where geometry decisions
  (side-of-line tests, junction snapping) depend on exact values. Tests
  run in at least two JS engines (e.g. Node/V8 plus a Firefox or WebKit
  run via Playwright) and compare a hash of the generated city.
- **Seed stability across code changes (my call).** The city data carries a
  generator version number. A seed is only guaranteed to give the same
  city within one generator version. During development, a version bump
  may invalidate old saves; no frozen copies of old algorithms. However,
  plot and building IDs must not depend on array order. Derive them from
  stable things (street name plus number plus sub-address, or a hash of
  position) so that small changes elsewhere don't renumber everything.
- Whole-city generation runs in a Web Worker and should finish in roughly
  10 seconds or less on an ordinary laptop, with a progress indicator.
- The map stays responsive (smooth pan and zoom) with every plot and
  building footprint in the city drawable, on the order of 150,000 to
  250,000 plots.
- Per-plot data is kept small: footprint, address, type and unit count, plus
  a seed for project 2 to expand on demand.

## Approaches considered

- **A. Everything in the browser, TypeScript (chosen).** Generation in a
  worker, rendering in the page. All four projects share one engine, and
  new seeds are instant. Cost: algorithms must be fast enough for the
  browser, so no very heavy simulation such as long erosion runs.
- **B. Python generator plus browser viewer.** Allows heavier algorithms,
  but means two languages, re-running a script for each new city, and
  duplicating logic, since on-demand house and person generation in
  project 2 has to live in the browser anyway.
- **C. Game engine (Godot).** Makes 3D street view easier, but it's a
  desktop app rather than a browser page, harder to test and screenshot
  here, and clumsier for the map and data-heavy parts.

The user chose A.

## Generation pipeline (shape decided; algorithms left to the builder)

Each stage consumes the output of earlier stages:

1. **Terrain:** a heightmap covering 15 km × 15 km, with a broad river
   valley running west to east, hills to the north and south, and scattered
   drumlins.
2. **Water:** the main river follows the valley, and one or two
   tributaries join it. Docks sit on the downstream (western) stretch. The
   canal loops around the northern side, following contours, and links to
   the river at one end.
3. **City centre point and grid:** the centre point sits just north of the
   river. A grid of about 1.5 km is laid around it, rotated to suit the
   terrain and river, with a few hills breaking it.
4. **Railways:** two or three termini at the grid's edge. Lines run out
   along the river and the valleys, plus a cross-river link. Stations are
   spaced along them.
5. **Main roads:** radial roads from the grid edge out to the city edge,
   with gentle curves that follow terrain, and one or two partial ring or
   orbital routes. Motorways are required (user request, 2026-12-08), see
   "Motorways" below.
6. **Bridges and crossings:** wherever a road or railway crosses the river,
   canal or a railway. The crossings are recorded so the network stays
   connected.
7. **Districts:** the land between main roads and water is divided into
   named districts. Each is given a lean (business or housing), and a sub-type
   that follows the ring pattern above, with some randomness.
8. **Local streets:** the street pattern inside each district suits its type:
   - tenement grids close in;
   - curving villa streets on hillsides;
   - terraces in the middle ring;
   - scheme layouts and cul-de-sacs on the edge;
   - large blocks for industry and docks.
9. **Shopping:** the central hub is a large covered centre plus surrounding
   shopping streets in the grid. Each district gets a local high street or
   parade on its main road.
10. **Blocks and plots:** street blocks are split into plots fronting a
    street. Each plot gets a building type and footprint suited to its
    district. Parks, schools, churches, stations and open ground are
    included.
11. **Naming:** districts first, then streets, with names chosen to fit
    each street's shape and setting and unique within the city (a name can
    repeat only with a different street word, e.g. Kelvin Road and Kelvin
    Court).
12. **Addressing:** number every plot per the addressing rules.
13. **Units:** a dwelling or business-unit count per plot, tuned so total
    residents land in the target range. Use a household-size assumption
    of about 2.1 people per dwelling to check.

## Motorways (added 2026-12-08 at the user's request)

- Glasgow-style urban motorways:
  - one inner motorway that skirts the west and north edges of the central
    grid. It crosses the river on a high bridge and runs out to the city
    boundary at both ends;
  - one or two radial motorways that branch from it towards the
    south-west and/or north-east boundary.
- **Limited access:** motorways meet the rest of the network only at
  interchanges, spaced roughly 1.5–3 km apart where a motorway meets a main
  road. Everywhere else they cross roads, railways, the river and the canal
  grade-separated, on bridges or flyovers. There are no junctions with
  local streets, no frontage plots and no addresses.
- **Width:** 24 m.
- **Names:** invented motorway numbers in UK style, e.g. "M81", "M84".
  They are exempt from the street-word list.
- **Routing:** motorways are car-only, and walking routes never use them.

## The map (decided)

- Top-down, styled like a clean printed city map: water blue, parks green,
  roads drawn by class (motorway, main, local), railways dashed, building
  footprints tinted by district lean, and labels at sensible zoom levels.
- Zoom range from the whole city (district names, main roads, river) down
  to plots (house numbers visible).
- Click a plot to see its full address(es), building type, district and unit
  count.
- A search box finds a street or an address and flies there. It is cheap to
  build, and it proves addresses are unique and resolvable, which project 4
  depends on.
- A seed box and a "new city" button.

## Left to the builder

- Specific algorithms: noise functions, road growth method (e.g. L-system,
  tensor field or agent-based), block subdivision method.
- Renderer technology: Canvas 2D with cached tiles, WebGL, or a library.
  The only constraint is the performance target above.
- Name-generation approach: syllable or component lists, weights and the
  Scottish-flavoured vocabulary.
- Exact numbering scale per street type, and exact rates of historical gaps.
- Project tooling: build tool, test framework, folder layout.
- How the data model is organised, provided it exposes for later projects:
  - a road graph with classes, names and crossings, routable for walking
    and driving;
  - a rail graph with stations;
  - a water graph for the canal and river (my call, since canal boat travel
    is planned for project 4), with landings, locks and the canal–river
    link;
  - explicit transfer points joining modes: station entrances and boat
    landings linked to the street graph, plus footpaths and footbridges.
    These are created during generation, so the street and plot layout
    near stations and waterside accounts for them;
  - districts with names and leans;
  - plots with footprint, addresses, type, unit count and a seed.

## Done looks like

- Open the page, enter or accept a seed, and within about 10 seconds see a
  Glasgow-flavoured city: river, northern canal, central grid, radial
  roads, railways into termini, and named districts.
- Zoom into any residential street and see plots with house numbers that
  run outward from the centre: odd one side and even the other, with
  natural gaps.
- Click a tenement and see `0/1 … 3/2, 45 Something Street`.
- Search for an address and land on it.
- The same seed gives an identical city on reload.
- Automated tests cover determinism and the addressing rules:
  - parity per side;
  - ascending outward;
  - uniqueness of full addresses;
  - corners belonging to one street;
  - every road reachable from the centre.
