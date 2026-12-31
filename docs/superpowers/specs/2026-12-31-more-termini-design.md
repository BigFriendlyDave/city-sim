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

- Trains that turn round, and depots (asked for during step 1): see "Turning round and depots" below.

- Clocks and boards (asked for during step 1): clocks in the streets and stations that show the city's own time, the one on a
  hall's front included, which is only painted now; and a departures and arrivals board in the stations that lists the trains
  as they run. The board comes after the depots, which change when trains come and go. As built: the time is the case's own while
  one is being played, and else that of the player's computer; the boards count minutes, since a case's clock stands still between
  actions and the trains do not. A clock on a post stands in every shopping parade and high street, and in each street of the centre.

**Steps:** 1. wires. 2. entrances on streets. 3. level ground. 4. turning round and depots (its own design first). 5. clocks and
boards. 6. speed, full tests, review.

## Turning round and depots (step 4; approved and built)

Each direction of a route is a run of its own that fades in at its first stop and out at its last, both ways independent.

**Measured (24 cities, size 15000):** 26 to 39 trains run at once in a city, each line every 7.5 minutes each way. The outer end of
a line is nearly always at the edge of the map, with no land beyond it. So the fading that shows is at the inner ends, at the big
stations (20, in 15 cities). At those a trial fitted turning trains into the timetable in every city, still every 7.5 minutes and
with every run kept. All 20 have room for a depot (125 m by 14 to 24 m, at most 6 m of slope) beside at least one of their pairs of
tracks, 230 to 870 m out, and at least one pair with gaps for empty trains both ways. Three pairs, all shared by two or three lines, have
no gap or none one way; those trains only turn round. In the trial one pair had three trains standing at once, for two platforms.

**Turning round:** a train that arrives at a big station stands at its platform for 50 s at the least and goes back out as the next
departure of its own line, so that it never changes colour. A crossover outside the hall joins the two tracks of a pair. An arrival takes
the free platform; no departure within 40 s before it, and never more than two trains on a pair. The timetable is chosen to suit.
A line that ends alone at a station inside the city does the same there.

**Depots:** at most two for each big station, on the pairs with room and gaps, nearest first: an engine shed with open sidings, on
ground levelled as for the stations, with its own lead off the track, wires, fence, and trains standing in it. On the map too. It
stands only on open ground and changes no street, building or parked car.

**Going out of service:** about once an hour on each line that can reach a depot, a train that has arrived runs empty to the depot
("Not in service" on its front) and another comes from it to take the next departure.

**Left as they are:** the outer ends, where the line runs on out of town; stations in the city where lines meet at an angle and
there was no room for a big station (trains fade there still); trams. Journey times, people and cases do not change.

**Approaches:** (a) turn round in the platforms, with depots for a change of train: chosen. (b) Every train to the depot after
every run: far too many empty trains for the gaps. (c) A depot at the outer end of each line: there is no land.

**Order:** 4a turning round; 4b the depots, standing; 4c trains to and from them.
