# Trams (Stage 2, Slice 2): Design

## Intent

Stage 2 of the water-and-transport design (`2026-12-09-water-and-transport-design.md`) adds a public transport layer.
Slice 1 (`2026-12-16-journey-planner-slice-design.md`, merged) added the rail routes, the underground and the journey
planner. This slice adds **trams**: street-running routes from the outer suburbs, in along main radial roads, through
the centre and out again. They join the same journey planner, map, stop panel and search.

**Why:** trams give the districts between the subway Circle and the city edge a fast, frequent way into and across
the centre, on roads that already exist. The rail reaches the edges but thinly; the subway serves only the middle.

## Already decided (stage 2 design, and the user in this conversation)

- 2–5 tram routes along main radials and through the centre.
- Stops every 400–600 m.
- Trams share the roads: no new track cuts through plots.
- Speed about 18 km/h including stops; a tram every 8 minutes (tunable constants).
- Coloured routes show at city zoom. Clicking a stop lists its routes and frequencies.
- Every stop is walkable from the street graph. Stops of different routes or modes within 150 m walk get an
  interchange (slice 1's rule, unchanged).
- **The routes reach the outer suburbs (user).** Each end lies 5–6.5 km × k from the centre (k = size / 15000),
  short of the city edge.
- The design below was approved as proposed (user: "outer suburbs, run with your design").

## Goals

- **Routes:** 3–4 tram routes at full size (seeded, within 2–5); 1–2 below full size; at least one on every map from
  size 3000 up, and generation never throws.
- **Shape:** each route is a through route: from an outer end, in along a main radial, through the centre, out along
  another radial. The two ends' bearings from the centre are at least 90° apart. Different routes use different
  radials where the city has enough.
- **Ends:** at a rail station or a shopping area 5–6.5 km × k out, else the furthest point of the route's radial in
  that band.
- **Stops:** one every 400–600 m along the route, at road nodes (junctions preferred). A stop within 60 m of another
  route's tram stop is that stop (shared).
- **Names:** "Tram 1", "Tram 2", … each in its own colour, distinct from the rail and subway colours.
  A stop takes the name of a rail or subway station whose entrance is within 150 m walk; else the street crossing at
  its junction; else its own street. Tram stop names are unique among tram stops.
- **Map:** a solid line in the route colour along the street, at every zoom. Routes sharing a street are drawn side
  by side. Stops are small markers.
- **Panel:** a tram stop's panel has Type "Tram stop" and one row per route: "every 8 min · ← prev · next →".
- **Search:** tram stops are found by name, labelled "<name> tram stop".
- **Journeys:** the planner rides trams like any route. Legs read e.g. "Wait 4 min at Byres Road tram stop",
  "Tram 2: Byres Road → Gallowgate, 6 stops, 9 min".

## Non-goals

- Buses (next slice). Universities as anchors (later).
- Tram depots, timetables by time of day, capacity or crowding.
- New road building for trams.

## Anti-goals

- A route that doubles back on itself, runs down a cul-de-sac, lane or footpath, or uses a motorway.
- Track or stops in water, or a route crossing water other than on a road bridge.
- Changing any stage-1 output or the subway: every stage up to `units` stays byte-identical, and the underground plan
  is unchanged (only interchanges can gain tram links).
- A slower first map: the city is still posted before the `transit` stage runs, and the stage stays within 1500 ms
  at full size.

## Constraints

- Deterministic: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed), total-order sorts.
- `GENERATOR_VERSION` becomes 7; `hashCity` covers the new routes and stops through `transit`.
- Trams use the road graph, never the curved-path router (stage 2 design).

## Approaches

- **A. Keep the radials from the main-road stage.** `buildMainRoads` knows its radials, but its edge ids are invalid
  after the road graph is compacted. Keeping them means mapping ids through later stages: exact, but it touches
  stage-1 code that must stay byte-identical, and it misses main roads added later.
- **B. Cheapest path on the finished road graph (chosen).** From each end, the cheapest path to the centre over
  walkable, non-motorway roads, with main roads cheap and local roads several times dearer (lanes and footpaths
  excluded). It finds the radials without bookkeeping, uses only the city as built, and is a few Dijkstra runs.
- **C. A new tram router.** Free alignment like the subway. Rejected: trams must share existing roads.

## How it fits (calls the user left to the builder, as proposed)

- New mode `'tram'` in `TransitMode`; tram stops get ids `t1…`, routes `T1…` named "Tram 1…".
- A tram stop's entrance is its own road node.
- Stop spacing is in real metres, not scaled by k: walks to a stop are real distances. Route length scales with k
  through the end band.
- The stop panel, search labels, journey rows and stop picker learn the tram mode (slice 1 told subway from rail by
  whether a stop has a rail node; that no longer suffices).
- Interchanges are recomputed over all stops with slice 1's rule.

## Left to the builder

- The exact cost weights, how candidate ends are scored, and how radials are kept distinct between routes.
- The side-by-side offset, marker style and the zoom at which stops appear.
- How tram stop names are made unique.
- Constants within the ranges above, kept in one place.

## Done looks like

- Full size: 3–4 tram routes, each from an outer suburb through the centre, visible in colour at city zoom.
- Small sizes (3000–6000): at least one tram route.
- Clicking a tram stop shows its routes, every 8 min, with neighbours. Search finds "<name> tram stop".
- A journey across the city can use a tram, and its legs read correctly.
- Tests cover: route shape (ends in band, ≥ 90° apart, no doubling back, only main/local roads, no motorways),
  stop spacing 400–600 m, shared stops, names unique, interchanges with rail/subway, small sizes, stage time,
  stages up to `units` and the underground unchanged, and the e2e journey still passing.
