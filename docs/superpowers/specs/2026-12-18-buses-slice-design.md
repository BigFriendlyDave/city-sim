# Buses (Stage 2, Slice 3): Design

## Intent

Stage 2 of the water-and-transport design (`2026-12-09-water-and-transport-design.md`) adds a public transport layer.
Slice 1 added the rail routes, the underground and the journey planner; slice 2 added trams. This slice adds
**buses**: a dense network of numbered routes on the city's own streets, some running into the centre and some
across town between districts. They join the same journey planner, stop panel and search, and show on the map as
plain bus lines with stop markers when zoomed in.

**Why:** rail, subway and trams reach the centre and a few radials. Buses fill everything between, so that nearly
every address is a short walk from some service and the planner covers the whole city, ready for the game.

## Already decided (stage 2 design, and the user in this conversation)

- About 30–60 numbered routes at full size: a mix of radial routes into the centre and cross-town routes between
  districts.
- They run on main roads and suitable local through-roads, never down cul-de-sacs or closes.
- Stops every 300–400 m, shared where routes overlap.
- Speed about 14 km/h including stops; a bus every 10–20 minutes by route (tunable constants).
- Buses appear only at closer zoom, so the whole-city view stays clean. Clicking a stop lists its routes and
  frequencies. Every stop is walkable from the street graph. Stops of different routes or modes within 150 m walk
  get an interchange (slice 1's rule, unchanged).
- **Map look (user): option B.** One plain line along every road a bus uses, plus small stop markers, both from
  street zoom. A single route's own line appears only when the user picks it from a stop's panel, or when a planned
  journey rides it.
- The rest of the design below was proposed and approved as is (user: "plain line with stop markers, run with your
  design").

## Goals

- **Routes:** 30–60 at full size; fewer on smaller maps, roughly in proportion to area (route count × k², with
  k = size / 15000), and at least 3 on every map from size 3000 up. Generation never throws.
- **Mix:** about two thirds radial (an outer district to the centre) and one third cross-town (district to district
  without passing through the centre).
- **Coverage:** routes are chosen by how many people live and work along them (plot dwellings and business units),
  so that most addresses are within about 400 m walk of a bus stop. **Coverage (user, after measuring Task 1):** about
  80% of dwellings within 400 m walk of a bus stop at full size is accepted; the centre is near fully covered and the
  outer suburbs more thinly, as 60 routes run out there. The test floor is 70% per seed (seed 8 measures lowest).
- **Roads:** main and local roads only (never motorway, lane or footpath), and never into a dead end: a cul-de-sac,
  close or branch of streets that ends without a loop. **Estate termini (user, after the final review):** an estate
  reached by one road whose streets loop may hold a route's end, as a terminal loop; a route's middle never enters
  one. Water is crossed only on road bridges. A route never doubles back along the same street.
- **Numbers:** radial routes 1–49, numbered clockwise round the compass from north by the bearing of their outer end;
  cross-town routes from 50 up, in the same compass order by their midpoint. Route names are "Bus 1", "Bus 52", ….
- **Frequency:** every 10, 12, 15 or 20 minutes; the routes serving the most people get the most frequent service.
- **Stops:** one every 300–400 m along each route, at road nodes (junctions preferred). A stop within 60 m of another
  bus stop is that stop (shared between routes). Bus stops are separate from tram stops; a bus stop and a tram, rail
  or subway stop within 150 m walk get an interchange.
- **Names:** a stop beside a station (entrance within 150 m walk) takes the station's name, one bus stop per station
  name; otherwise "<street> / <cross street>" at a junction, else the street and the district. Bus stop names are
  unique among bus stops.
- **Map:** from street zoom, one plain line along each road used by any bus route (one line however many routes share
  the road), and a small marker at each bus stop. Clicking a bus stop opens its panel. In the panel, each route row
  can be picked: the map then draws that route's own line until another is picked or the panel closes. A journey
  that rides a bus draws its bus legs as usual.
- **Panel:** a bus stop's panel has Type "Bus stop" and one row per route: "Bus 12 · every 10 min · ← prev · next →".
- **Search:** bus stops are found by name, labelled "<name> bus stop".
- **Journeys:** the planner rides buses like any route. Legs read e.g. "Wait 5 min at Byres Road / Hornbeam Street
  bus stop", "Bus 12: Byres Road / Hornbeam Street → Gallowgate, 9 stops, 14 min".

## Non-goals

- Universities as anchors (later).
- Bus depots, timetables by time of day, night buses, express or limited-stop services, capacity or crowding.
- Bus lanes, new roads or turning circles.
- Changing the trams, the underground or the rail routes.

## Anti-goals

- A whole-city view cluttered with bus lines: nothing bus-related draws below street zoom.
- A route that runs into a dead end, uses a motorway, lane or footpath, crosses water off a bridge, or doubles back.
- Routes that duplicate one another end to end.
- Stop names that repeat, or that read like "Byres Road 7".
- Changing any stage-1 output, the underground or the trams: every stage up to `units` stays byte-identical, and the
  earlier transit routes and stops are unchanged (only interchanges can gain bus links).
- A slower first map: the city is still posted before the `transit` stage runs, and the whole stage stays within
  1500 ms at full size. Planning a journey stays quick enough to feel immediate.

## Constraints

- Deterministic: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed), total-order sorts.
- `GENERATOR_VERSION` becomes 8; `hashCity` covers the new routes and stops through `transit`.
- Buses use the road graph, never the curved-path router (stage 2 design).

## Approaches

- **A. Fixed recipe by district (rejected).** One radial per outer district to the centre, plus cross-town links
  between neighbouring districts. Simple and predictable, but it ignores where people live: big districts get the
  same single route as small ones, and coverage gaps are left wherever districts are large.
- **B. Greedy demand cover (chosen).** Sum dwellings and business units on a coarse grid. Repeatedly add the
  candidate route that serves the most demand not yet within reach of a stop, per kilometre, with a penalty for roads
  that already carry many routes; radial candidates run from an outer cluster of demand to the centre, cross-town
  candidates between two district centres away from the centre. Paths are cheapest paths on the bus roads (main
  roads cheapest). Stop when the route budget is spent or new routes add little. It follows where people are, and
  the coverage goal falls out of it.
- **C. Corridors first, then routes (rejected).** Pick a set of bus corridors, then cut them into routes. Closer to how
  real networks evolve, but two hard problems instead of one, for no visible gain here.

## How it fits (calls left to the builder, as proposed)

- New mode `'bus'` in `TransitMode`; bus stops get ids `b1…`, routes `B1…` with names "Bus N" (N the public number).
- A bus stop's entrance is its own road node. Stop spacing is in real metres, not scaled by k.
- The stop panel, search labels, journey rows and stop picker learn the bus mode, as they learned trams.
- The panel's route rows become pickable (for every mode; only buses need it to see a route at all).
- Interchanges are recomputed over all stops with slice 1's rule.
- Route colours: buses share one bus colour for the plain lines and markers; a picked route and a journey's bus leg
  are drawn in that colour, stronger and wider.

## Left to the builder

- The demand grid's cell size, the candidate generation and the scoring weights, and how "adds little" is judged.
- How dead-end pockets are detected (e.g. edges whose removal cuts off a part of the network with no main road).
- The exact street zoom for bus lines and markers, the marker style and the bus colour.
- How stop names are made unique.
- Constants within the ranges above, kept in one place.

## Done looks like

- Full size: 30–60 bus routes; about 80% of dwellings within 400 m walk of a bus stop (at least 70% on any seed).
- Small sizes (3000–6000): at least 3 routes.
- From street zoom, plain bus lines and stop markers; nothing bus-related at city zoom.
- Clicking a bus stop shows its routes, frequencies and neighbours; picking a route draws it.
- Search finds "<name> bus stop". A journey across the city can use buses, and its legs read correctly.
- Tests cover: route roads (main/local only, no dead-end pockets, water only on bridges, no doubling back), route
  numbers and mix, stop spacing 300–400 m, shared stops, unique names, interchanges, coverage, small sizes, stage
  time, stages up to `units` and the earlier transit unchanged, and the e2e journey still passing.
