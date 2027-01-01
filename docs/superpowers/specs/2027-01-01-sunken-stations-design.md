# Stations below the street

**Why.** At Finfield Central (seed 1) Finfield Street crosses the railway 8 m from the station's middle, both at ground level: the platforms look as if
they lie on the street, and the front of a standing train is inside the road. In 12 cities 45 stations have a street over the tracks within 72 m of their
middle at track level. Cuttings exist already (`src/street/cuttings.ts`) but none comes within 45 m of a station.

## Approaches
1. **Dig the railway down (picked).** The street stays as it is, which is already drawn as a bridge, and the tracks and platforms lie in a cutting under
   it. Uses the cuttings that there are. Measured room: 34 of the 45, Finfield among them.
2. Raise the railway on arches. Streets, drawn as bridges now, would have to come down, and the long ramps would block level streets further along.
3. Move the platforms away from the bridge. Trains would no longer hide, but the station would still be level with its street. Kept as the fallback.

## Design
- A sunken station's tracks and platforms are level about 5.5 m below the street for some 72 m each way along every line, then come back up over 45 to 110 m. All
  the lines at a station go down together. Steep stone walls line the platforms, grass banks the rest, with a railing along the top.
- The street crosses on its bridge, with the railway open to both sides of it. The pavement keeps its parapet, with a gap at each stair.
- Stairs go down from the street to every platform. The name, clocks and boards are on the platforms; the canopy covers part of each platform and no longer the road.
- People use the stairs, so platforms across the line can be reached from the street over the bridge, and fewer stand empty.
- Trains, wires, masts and the view from the train side follow the lower tracks. You can walk down in street view.
- Where there is no room (11 of 45) the platforms and the stopping place move along the line clear of the street where they can, so that no train stands inside a road.
- Not changed: the city, journeys, times, residents, saves, big arched stations, underground stations. Only what is drawn.

## Steps (stop and report after each)
1. The cutting, tracks, trains and platforms below the street.
2. Stairs, walls and railings, canopy, and walking down.
3. People on the stairs, and the stations without room.
4. Speed, full tests, final review.

## Checks
At every such station in several cities: no part of a standing train within a road or the ground; at least 4.8 m from rail to bridge; no building, level street or
water cut into; every platform that is served has stairs from a street; the heights of ground, platforms and trains agree.

**As built, step 1.** 29 of the 45 go down. At the rest a street, a building, the next station or a public footpath over the line is too close; those with only
a footpath in the way could go down if it had a footbridge (step 3). Where a bank has no room the cutting has upright sides. The ground's coarse grid now follows
every cutting: before, a spike of uncut ground could stand at its corners, in the older cuttings too.

## As built, step 2

- The pit has walls along its whole length, not walls by the platforms and grass banks beyond: banks left a ragged edge, and took room that stairs and paths need. The walls have a coping, a strip of grass and a railing, and stop under a bridge.
- `src/street/sunken.ts` lays out the walls, the stairs, the roofs and the paths; `relay` adds them (`RailNode.down`, and edges with `GEdge.to`). `src/map/pits3d.ts` draws them.
- Each stair is at the back of its platform near one end, never under a bridge, with a path by the shortest clear way to a pavement or to what is left of the old path. An old path that led onto the tracks is cut short at the wall, or goes.
- The stairs start from the ground beside the street, not from the bridge, so the parapet has no gap.
- Every station below the street has at least one stair. In 12 cities, 53 of 62 platforms have their own; the other 9 have no room, or no clear way to a street.
- Each platform has a roof of its own where there is room, in place of the one canopy over the tracks. The station's name is on a post at the top of its first stair.
- Left for step 3: people still go by the old paths.
- Laying out the railway (`relay`) takes about 0.5 to 1 s longer than before for a city: to be looked at in step 4.

## As built, step 3

- People go to and from a platform below the street by its stair (`stairsTo` in `src/street/riders.ts`), and wait clear of it. Nobody uses a platform that has no stair.
- 41 of the 45 stations in 12 cities go down, where 29 did. What made the room, each only where it is needed: a street may come right up to the railing (`OVER_CUT`), as it is drawn on the uncut ground; the pit is narrow near the middle and wide at the platforms (`TIGHT`); a bridge is drawn up to 6 m longer at each end, over the wider pit (`LONGER`, `Sunk.spans`; the street itself is unchanged); a footpath that crosses gets a bridge (`Sunk.paths`).
- A station goes down only if it has a platform and a stair there. The four that stay up have a street along the tracks beside them (Cairn Central, North Kirk and North Westermuir Central) or no way for a stair (Fernbrae). Their platforms were clear of the street already; the crossing itself is as it was.
- A stair can be further along its platform than the end, clear of the boards: 77 of 86 platforms have one.
- Put right: at the very end of a line the track could jump up to street level, by rounding; and the foot of a stair on a sloping platform was up to 0.9 m off.

## As built, step 4

- Laying out a city takes about 0.1 to 0.2 s longer than before this work, where it took 0.2 to 0.45 s longer at first: the cuttings are worked out once for the two stages (`shareCuttings`), and a path is not looked for past the length of one already found (`wayFrom`, `most`). The first view of street view sets up in about 0.1 s more.
- What is drawn round a station below the street is worked out once (`pitOf` in `src/street/scene.ts`), so a step beside one takes 2 to 5 ms more to work out than before, not 6 to 10.
- Checked in 12 cities: nothing crosses a sunk track on the level, and every one of the 77 stairs can be walked down.
