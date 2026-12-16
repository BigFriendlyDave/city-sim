# Stage 2, slice 1: Journey Planner and Underground — Design

Date: 2026-12-16
Builds on: `2026-12-09-water-and-transport-design.md` (stage 2 goals) and everything merged on `main` up to `6f0f20d`
(Glasgow-like and Pittsburgh-like cities, generator version 5).

## Why this exists

The story game (project 4) has the player travel the city to follow leads, and travel takes game time. The user wants
the city to have a public transport network that can actually be travelled: routes, stops, journey times and waits.
Stage 2 of the water-and-transport design covers that network: underground, trams, buses and a journey planner.

The user chose to build stage 2 as a series of slices. The first slice gives a travellable network end to end, which
later slices extend; the user does not have to wait for every mode before trying a journey. **This slice:** the journey
planner over walking, the existing suburban and low-level rail, and new underground routes, with a From/To box on the
map. **Later slices,** each with its own plan and merge: trams, then buses. Both join the same planner.

## Goals

### The transit network (generated)

- **Routes.** Each route has an id, a mode, a name, a colour, its stops in order, whether it is a loop, a headway
  (minutes between services) and its track as a polyline.
  - **Suburban rail:** every existing rail line (L1.., and the low-level lines LL1..) becomes a route of mode `rail`.
    Its stops are that line's stations in line order. It is not a loop. Headway 15–30 minutes by line, as a seeded
    pick, or a tunable constant per line kind.
  - **Underground:** 1–3 new routes of mode `underground` under the centre.
    - One is a **loop** around the centre with about 12–16 stations at full size. As a reference, Glasgow's Subway
      is a 10.5 km loop with 15 stations; the loop here crosses the river (both rivers in a Pittsburgh-like city)
      in tunnel.
    - The others, if any, cross the centre.
    - **Placed to serve places people go (user).** Some stations sit beside a rail station: within the 150 m
      interchange walk, at least at the central termini and the low-level stations near them. Others sit at shopping
      areas: the centre's shopping hub, and high streets or parades the route passes near. Not every station has to
      serve one of these. Each underground route has at least one interchange with rail.
    - Underground headway 4 minutes.
- **Stops.** Each stop has an id, a name, its position, the routes that call there and an **entrance**: a road-graph
  node, so that it can be walked to.
  - Rail stops are the existing stations. Their entrances are the existing `station_entrance` transfers.
  - Underground stations get names in the same style as other stations. They never lie in water, and their entrance
    is a road node on the street network, on the same bank as the station.
- **Interchanges.** Where stops of different routes lie within about 150 m walk of each other, they are linked by
  walking. Walking runs on the road graph, so an interchange never crosses water except by a bridge.
- **Times.** The minutes between consecutive stops come from track length and the mode's average speed, stops
  included. These are tunable constants: underground about 30 km/h, suburban rail about 45 km/h, walking 5 km/h.
- **Deterministic.** The network is part of the generated `City`, with the same seeded maths as everything else.
  It hashes the same in every JS engine.

### The journey planner

- **Input:** two points: addresses, streets, stations or map positions.
- **Output:** the fastest journey, or none. A journey is a list of legs:
  - **walk:** from, to, minutes, path;
  - **wait:** at a stop, for half the route's headway;
  - **ride:** route, boarding stop, alighting stop, number of stops, minutes, path.
  It also has a total time. A walk-only journey is a valid answer when it is fastest.
- **Runs on demand,** never during generation.
- **A pure function** of the city and the two points, so that it can be tested and gives the same answer every time.
- **Fast enough to feel instant.** Building its graph once takes at most about 1 s at full size; each query after that
  takes at most about 300 ms.

### On the map

- **Underground routes** are drawn in their colours, dashed like the existing tunnels, with station markers. They
  show at every zoom, since there are only 1–3 of them.
- **A From/To box** reuses the existing search: type an address, street or station in each field, and the map draws
  the journey. A panel lists its legs with their times and the total.
- **Clicking an underground or rail station** shows, in the existing station panel:
  - its routes;
  - the next stops each way;
  - each route's frequency.

## Non-goals (this slice)

- Trams and buses. They come in later slices.
- Clock timetables, first and last services, vehicles on the map, fares and crowding. These are the stage 2 design's
  non-goals.
- Ferries and canal services.
- Universities. None exist in the generator yet; a later piece of work adds them, and the underground can then be
  routed past a campus (user).
- Changing anything in stage 1's water, roads, rail or plots. The output of every stage up to `units` stays
  byte-identical.

## Anti-goals

These would count as failures even if they technically work:

- A stop that can't be walked to from the street network, or an underground station in water.
- An interchange or walk leg that crosses water without a bridge.
- A route that doubles back on itself.
- A whole-city view that looks like spaghetti. With only underground routes added, this is easy to avoid, but it
  sets the drawing rules that trams and buses follow.
- **Slower first map.** The map must appear as soon as it does today. Full-size generation must not go well past
  about 12 s in total, the stage 2 design's ceiling, including this slice.
- A journey that is obviously wrong: slower than walking the same trip, or riding past the destination and walking
  back when an earlier stop would do.

## Constraints

- Every project 1 and stage 1 constraint still applies:
  - deterministic, with our own maths functions and seeded random numbers;
  - the same city in every JS engine (QuickJS test);
  - generation runs in the browser worker;
  - smooth pan and zoom.
- **Generator version 6.** Version 5 cities differ only by the new transit network.
- **Built after the map appears.** The worker posts the city as today. It then builds the transit network as a further
  stage and posts it, so the map is never held up. `generateCity` (and tests, and QuickJS) still runs every stage,
  transit included.
- **Underground alignment** uses the existing curved-path router (`src/gen/router.ts` / `routeRail`), with its tunnel
  rules, as the stage 2 design requires. Trams and buses (later) will use the road graph instead.
- **Small maps** (size 4000–6000) get a smaller network scaled by k, at least one underground route, and must not throw.

## Approaches considered

- **A. Thin travellable slice first (chosen by the user).** Planner, walking, existing rail and new underground in
  one slice; trams and buses after. The user can take a journey soonest, and the planner's data model is proved on a
  small network before buses multiply it.
- **B. All routes first, planner last.** Tidier layering, but nothing can be travelled until the end.
- **C. Planner only over existing rail and walking, underground later.** Smaller still, but the stage 2 headline,
  the Subway-like loop, would be missing from the first thing the user sees.

## Decided

- Slice order: planner + underground first, then trams, then buses (user).
- Underground stations anchor on rail stations and shopping areas where the route can reach them; the rest are
  spaced along the route (user).
- From/To is typed only in this slice; map positions are an input the game passes to the planner, with no new
  click-to-set on the map (user).
- Transit is built after the map appears, in the same worker, and posted as a second message (my call, allowed by
  the stage 2 design).
- Underground: one loop, plus up to two crossing routes, at full size (stage 2 design). Interchange walk 150 m,
  speeds and headways as listed above (stage 2 design).
- Journey legs and a half-headway wait (stage 2 design).
- An underground station beside a rail station is a stop of its own, linked by a walking interchange, as in Glasgow
  (my call).
- New underground tunnels keep clear of the low-level tunnels and their stations. The router's tunnel mode does not
  avoid existing track by itself (my call).
- The worker stays open after posting the city, to post the transit network as a second message; the client's
  protocol changes to match (my call).
- `hashCity` covers the transit network (my call).

## Left to the builder

- Where and how the transit model lives in the `City` type, and the stop and route ids.
- How the underground loop is placed: for example, a ring at a set distance round the grid centre, with stations
  spaced along it and snapped to dry land with a reachable entrance. Station spacing is the builder's call, at about
  600–900 m at full size, scaled by k.
- The planner's algorithm, for example Dijkstra over road nodes plus per-route platform states. Boarding costs half
  the headway; changing is a walk plus a wait.
- Whether the planner runs on the main thread or in the worker, within the time limits above.
- Route colours and the panel layout, following the map's existing style.
