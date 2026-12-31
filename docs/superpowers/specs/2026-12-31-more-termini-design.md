# Big stations in more cities, and wires for the trains

**Why:** the laid-out terminus (2026-12-31-terminus-design.md) was liked, but only 7 of 24 cities had one. The player also asked
for overhead wiring for the trains.

**Measured (24 cities, size 15000):** the commonest reason for no hall is that the station has no footpath of its own, not the
slope. An entrance that may face any street nearby gives 14 cities; levelling the site as well gives 17 (21 stations).

**Approaches for the other stations:** (a) loosen what lines may cross: tracks through buildings and streets, ugly; (b) change the
generator: ends open cases; (c) let the front face a street, and level the ground in what is drawn. Chosen: (c).

**Design**
- Wires (`src/street/masts.ts`, `src/map/wires3d.ts`): masts beside open track, 45 m apart, one each side or one for both tracks;
  a contact wire over each track with a sagging cable above it. In a hall they hang from the arch. They stop with the rails at
  tunnels, and dip under road bridges. The middle carriage has the arm up to the wire.
- Entrances: a path from the nearest street (`GEdge.meets`: it starts at the kerb, part of the way along) to the front. A station that
  has its footpath keeps its layout as it is; one that a public path runs through is left alone. Walks are led to the doors by the
  streets (`relayJourney`). Parked cars are as the cases know them, so one may stand at the mouth of the path.
- Level ground: on a slope (1.2 to 6 m under the hall) the ground is made level at a middle height, with grass banks round it
  (`hall.grades`, applied in `ground.ts` to everything that asks for a height). The tracks climb and fall as they did, and what the
  levelling adds fades away along them; the path slopes at 12% at the most. Streets, buildings and water stay exactly as they were,
  or there is no station.
- Nothing generated changes: people, journeys and cases are as before.

- Trains that turn round, and depots (asked for during step 1): each direction of a route is a run of its own, which fades in at
  its first stop and out at its last, on every line. Instead a train that arrives waits and goes back out as the next one the
  other way, over a crossover; one that goes out of service runs to a depot, and comes from it to start. Several depots are fine,
  so each line can use one near its own track. Their sites, the way in from each line, and how trains share the track with the
  rest are to be worked out, with numbers, before building.

- Clocks and boards (asked for during step 1): clocks in the streets and stations that show the city's own time, the one on a
  hall's front included, which is only painted now; and a departures and arrivals board in the stations that lists the trains
  as they run. The board comes after the depots, which change when trains come and go.

**Steps:** 1. wires. 2. entrances on streets. 3. level ground. 4. turning round and depots (its own design first). 5. clocks and
boards. 6. speed, full tests, review.
