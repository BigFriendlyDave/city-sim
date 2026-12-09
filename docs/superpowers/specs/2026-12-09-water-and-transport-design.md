# Natural Water, Curved Rail and the Public Transport Layer — Design

Date: 2026-12-09
Builds on: `2026-12-08-city-generator-design.md` (project 1, merged).

## Why this exists

The user looked at the first generated city and found the water and transport
too ruled-line:

- the river is nearly straight;
- railways turn corners;
- the motorway only reaches north and east;
- the canal is too linear.

Glasgow, the reference, has a winding Clyde, two named tributaries (the Kelvin
and the Cart), a substantial suburban rail network, low-level lines and a
Subway under the centre, and a dense bus network.

This matters for the story game (project 4). The player travels the city to
follow leads, and travel takes game time. The user wants public transport
built into the city now as a real, travellable network, not added later as
decoration. Mainly that means routes, stops, journey times and waits.

The user expects to tweak the result after seeing it, so a tunable design
(constants, not hard-coded shapes) matters more than getting every value
right first time.

## Stages (user chose approach B)

1. **Stage 1: landscape and heavy infrastructure.** The winding river, named
   tributaries, curving canal, curved and tunnelled suburban rail, and
   motorways in any direction. The user sees and checks the new map, then it
   merges.
2. **Stage 2: the public transport layer.** Underground, tram and bus routes,
   stops, interchanges, journey times, a journey planner, and display on the
   map.

Each stage gets its own implementation plan and its own merge. Stage 2 sits
on stage 1's roads and stations. Stage 2's detailed plan is written only
after stage 1 merges (my call), so the user's tweaks to stage 1 can't leave
it stale. Stage 1 must still expose what stage 2 needs: line identity, which
stations are underground, tunnel segments, and the curved-path router's
interface.

## Goals: stage 1

### Main river

- **Shape:**
  - It still runs roughly west–east just south of the centre and flows
    west, with docks downstream on the western stretch.
  - It meanders naturally: broad bends with sinuosity around 1.3–1.6, a
    few tighter bends near the centre, and wider, smoother reaches
    downstream.
  - Bend size scales with river width, as real meanders do.
- **Width** grows downstream, as now.
- **Avoid:** it must not look like noise squiggles (anti-goal below), and
  it must not cut the centre grid in half. The grid still sits on the
  north bank.

### Named tributaries

There are two, each with a generated Scottish-style river name. Glasgow is
only the flavour, so the names are not "Kelvin" or "Cart".

- **North-west tributary (Kelvin-like):**
  - It winds in from the north-west and joins the main river west of the
    centre.
  - It is 15–30 m wide.
  - A strip of parkland runs along much of it, like the Kelvin Walkway, and
    becomes open space in the plot stage.
- **Southern tributary (Cart-like):** it winds in from the south and joins
  the main river downstream (west).
- **Optional third:** a third, smaller unnamed burn is allowed (builder's
  call).
- **Crossings:** roads and railways that cross a tributary get bridges.
  Crossings are recorded as they already are for the main river.
- **Map:** tributaries are labelled with their names along their course.

### Canal

- It still loops around the north side and links to the river at one end.
- It follows the contours with real curves rather than a steady east-to-west
  march.
- The lock flight down to the river follows a bending route. Locks stay
  where the level drops.

### Suburban and mainline rail

- **No corners:**
  - Every line keeps a minimum turning radius.
  - Mainline: about 400 m (my call). Approaches to termini and tunnels:
    about 200 m.
  - This includes the links between termini. They no longer follow the
    rectangular ring round the grid.
- **Termini:** two main termini at the edge of the central grid remain,
  like Central and Queen Street.
- **Low-level lines:**
  - 1–2 lines dive into tunnels and cross under the centre, linking lines on
    opposite sides of the city.
  - Each has 2–4 underground stations in or by the centre.
  - At least one underground station sits beside or beneath a terminus,
    making an interchange.
- **Tunnels:**
  - Each tunnel has portals where the line goes underground and comes back
    up.
  - A tunnel needs no bridges over anything above it.
  - Roads, plots and buildings can sit above a tunnel. They cannot sit on a
    portal's open cutting.
  - Tunnels are drawn dashed. Underground stations have entrance markers at
    street level.
  - Tunnels may also be used to pass under a hill or a dense patch (builder's
    call).
- **Denser network:**
  - 6–9 lines radiate out to the edge at full size, following valleys and
    the river where they can.
  - Station spacing is about 1–1.5 km in the suburbs.
  - Target: 50–80 stations at full size (today a full-size city gets about
    21–26).
- **Placement and links:**
  - Every station keeps an entrance linked to the street graph.
  - Stations are named as now.

### Motorways

- **Inner motorway:** sits on any one or two sides of the central grid, as
  chosen by the seed. It is no longer always west and north.
- **Spurs:**
  - 3–4 at full size, in directions chosen by the seed.
  - Spurs are at least about 60° apart.
  - Each runs beside a main radial, so junctions stay short, as now.
- **Rules kept from project 1:** limited access, interchanges at most
  3.5 km apart, grade-separated crossings, and car only.

### Leftovers from project 1, folded in (my call)

Stage 1 reworks rail and motorways anyway, so it also fixes these:

- full-size seed 4 has about 866k residents, above the 650k–800k band
  (calibration in `src/gen/units.ts`);
- at size 6000, seeds 5 and 8 each have a station with no entrance, and
  seed 8 has two motorway crossings with no bridge;
- `forceConnector`'s result is ignored; a relocated terminus can end up on
  the wrong side of its line.

## Goals: stage 2

### Public transport layer

The layer is a set of named or numbered routes, each with a mode, a
colour, ordered stops and a service frequency.

- **Underground** (like the Subway or low-level metro):
  - 1–3 routes run under the centre. One of them is a loop around the
    centre, with about 12–16 stations.
  - These are separate from the mainline low-level lines in stage 1.
  - Underground routes reuse stage 1's tunnel rules and display: dashed
    lines and entrance markers.
- **Trams** (street level):
  - 2–5 routes along main radials and through the centre.
  - Stops every 400–600 m.
  - Tram routes share roads, so no new tracks cut through plots.
- **Buses** (street level, like First Glasgow's dense network):
  - Many numbered routes: about 30–60 at full size (my call).
  - They are a mix of radial routes into the centre and cross-town routes
    between districts.
  - They run on main roads and suitable local through-roads, never down
    cul-de-sacs or closes.
  - Stops every 300–400 m. Stops are shared where routes overlap.
- **Suburban rail** from stage 1 joins the same journey network as its own
  mode, using stage 1's stations.

### Stops, interchanges and names

- Every stop has a name taken from the nearest street, junction, landmark or
  station. Examples: "Byres Road", "Partick Cross", "Central Station".
- Every stop links to the street graph so it can be walked to.
- **Interchanges:** where stops of different routes or modes lie within a
  short walk (about 150 m, my call), the journey network gets a walking link
  between them, with its walking time.

### Stored for travel

- each route's stops in order, with direction, and loops marked;
- minutes between consecutive stops, from distance and the mode's average
  speed including stops (my call; tunable constants):
  - underground about 30 km/h
  - suburban rail about 45 km/h
  - tram about 18 km/h
  - bus about 14 km/h
  - walking 5 km/h
- the headway, i.e. how often a service runs (tunable constants):
  - underground every 4 minutes
  - suburban rail every 15–30 minutes by line
  - tram every 8 minutes
  - bus every 10–20 minutes by route
- walking links between interchanges, and from street-graph nodes to stops.

### Journey planner

The journey planner is my call: the user asked for the network to be
travellable now, and this is how that is proved and tested.

- **Function:** given two points or addresses, it returns the fastest journey.
  The journey covers walking to a stop, waiting, riding, changing, and
  walking from the last stop.
- **Waiting time:** waits are averaged as half the headway. Exact clock
  timetables are not built. The stored frequencies are enough to derive them
  later, once the game has a clock.
- **Map UI:** a "From / To" journey box (reusing search) that draws the
  journey on the map and lists its legs with times.

### On the map

- Routes are drawn in their colours.
- Buses appear only at closer zoom, so the whole-city view isn't spaghetti.
- Stops are labelled at street zoom.
- Clicking a stop shows its routes, the next stops each way, and the
  frequency.

## Non-goals

- exact clock timetables, first and last services, or day/night variation;
- vehicles moving on the map, crowding, delays and fares;
- road traffic simulation;
- ferries and canal-boat services. The canal's water graph stays as built
  in project 1;
- copying any real network's routes, names, colours or map styling.

## Anti-goals

These would count as failures even if they technically work:

- **Unnatural water:**
  - a river that wiggles like noise or zig-zags instead of bending
    smoothly;
  - tributaries that run in straight lines or join at right angles.
- **Unrealistic rail:**
  - any rail corner tighter than the minimum radius;
  - a tunnel portal inside a river, a dock or a building.
- **A messy transit map:** the whole-city view looks like spaghetti, or bus
  routes duplicate each other street-for-street.
- **Unreachable or wrong stops:**
  - a stop that can't be walked to from the street graph;
  - a route that doubles back on itself;
  - an interchange whose walking link crosses water without a bridge.
- **Regressions from project 1:**
  - addressing rules break;
  - roads become unreachable from the centre;
  - plots drop below 150,000;
  - residents leave the 650k–800k band;
  - generation goes well past about 12 s at full size.

## Constraints

All of project 1's constraints still apply:

- generation stays deterministic, with our own maths functions and seeded
  random numbers;
- the same city is produced in every JS engine;
- generation runs in the browser worker;
- the map pans and zooms smoothly.

On top of those:

- **Generator version:** `GENERATOR_VERSION` goes to 2 with stage 1 and to
  3 with stage 2 (my call). Every seed gives a different city from
  version 1. That is accepted, since nothing depends on saved cities yet.
- **Time budget:** stage 1 plus stage 2 may add at most about 3–4 s to
  full-size generation, keeping the total near 10 s.
  - If stage 2's network building is too slow, it may run as a second,
    lazily computed step after the map first appears.
  - The journey planner runs on demand, never during generation.
- **Shared routing engine:**
  - Rail and motorway alignment use one curved-path router. It enforces a
    minimum radius and prices slope, water crossings, tunnels and existing
    land use.
  - Stage 2 reuses it for underground routes.
  - Trams and buses follow existing roads, so they use the road graph, not
    this router.

## Approaches considered

- **A. One big change.** Everything in one plan and one merge. Fewest steps,
  but the user would wait longest to see anything. A wrong river would also
  mean redoing everything built on it.
- **B. Two stages (chosen).** Landscape and heavy infrastructure first, which
  the user checks and merges. Then the travel network on top. Stage 2
  depends on stage 1's roads and stations, so they get settled first.
- **C. Shared routing engine first.** The cleanest code, but the longest time
  before anything visible changes. B builds the same engine inside stage 1
  anyway.

## Left to the builder

- **Algorithms:**
  - the meander algorithm (e.g. a curvature-driven or sine-generated meander
    along the valley);
  - how tributary courses are grown;
  - the curved-path router's internals (e.g. A* on a heading-aware grid,
    then smoothing with clothoid or arc fillets).
- **Route design:** how bus and tram routes are chosen, e.g. demand from
  district residents and jobs, then greedy route building with an overlap
  penalty.
- **Journey planner:** e.g. Dijkstra over a stop–route graph with
  half-headway waits, or round-based RAPTOR.
- **Look and names:**
  - route colours;
  - bus numbering;
  - names for tram and underground routes and stops;
  - map styling of tunnels, portals and entrances.
- **Exact values:** within the stated ranges, kept as tunable constants in
  one place.

## Done looks like

### Stage 1

- **Water:**
  - The main river winds visibly at whole-city zoom.
  - Two named tributaries wind in from the north-west and the south.
  - The canal curves along the hillside.
- **Rail:**
  - The rail network spreads to the edges with 50–80 stations at full size
    and no rail corners.
  - 1–2 low-level lines cross under the centre, drawn dashed, with
    underground stations and entrances.
- **Motorways:** spurs reach out in at least three directions.
- **Tests cover:**
  - the minimum curve radius on every rail line;
  - no tunnel portals in water or plots;
  - tributary crossings bridged;
  - all of project 1's existing invariants, plus the folded-in leftovers.

### Stage 2

- **On the map:**
  - Coloured underground and tram routes show at city zoom; buses show
    closer in.
  - Clicking a stop lists its routes and frequencies.
- **Journey planner:** planning a journey between two addresses shows the
  walk, wait, ride and change legs with a sensible total time.
- **Tests cover:**
  - every stop walkable from the street graph;
  - every route connected end to end;
  - interchanges linked;
  - planner times that respect walking-only as an upper bound;
  - determinism of the whole layer.
