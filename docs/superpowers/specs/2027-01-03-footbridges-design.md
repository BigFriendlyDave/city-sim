# Footbridges between platforms, and names over streets

Asked for by the user: a way across for people on foot between the platforms of ordinary stations; and where the railway goes over a
street at a station, the station's name on the bridge with an arrow to the entrance. Approved 1 January 2027.

## Why

About 385 of 397 ordinary stations in 7 cities have two platforms. At about four in ten of those one is always empty: people would have
to walk over the rails to reach it.

## Approaches

1. **Footbridges everywhere (chosen).** Seen from the street and the train, and they fit nearly everywhere.
2. Subways everywhere: digging at every station, and little to see.
3. A mix: near twice the work for variety alone.

## Design

- Green steel, roofed and glazed, over the wires; a stair of two flights beside each platform, behind it, so no waiting room is lost.
- Where the platforms do not face each other, a raised path beside the line joins the foot of the stairs to the platform.
- People keep to the left on it. The player can walk over it.
- Sunken stations have none: their stairs go up to the street's own bridge.
- A raised station's bridges over streets have its name on both sides, with an arrow towards the entrance.

Not wanted: lifts, subways, moving any platform, any change to journeys or cases, which use the city as generated.

## Steps

1. The footbridges, and a check that they fit. 2. People on them, and the player. 3. Names and arrows. 4. Speed, full tests, review.

## As built, step 1

- `src/street/footbridges.ts` finds the place, `src/map/footbridge3d.ts` draws it. 362 of 363 ordinary stations with two platforms in
  7 cities have one; at South Drumfield Station in city 3 there is no room.
- The walkway's floor is 6.8 m over the line. It keeps 6 m from the station's middle, where the canopy is.
- Where the footpath into the station runs between the far stair and its platform, that stair goes down to the ground beside the path
  instead (`ground`), from where it is a short way to the slope at the platform's end.
- Masts, and trees, keep clear of it.

## As built, step 2

- `src/street/access.ts` (taken out of `riders.ts`) finds the ways from the street to each platform. Where there is none to one of the
  two, people go by the other platform and over the bridge (`over`). They keep to the left, and nobody crosses the grass under a stair.
- `src/street/bridgeways.ts` has the way over (`overBridge`) and the viewer's ways at a station (`stationWays`): in from the path or the
  street, along both platforms and over the bridge. `walk.ts` lays them when the viewer comes near, so that loading a city takes no longer;
  what one can walk on does not depend on where one has been.
- A few stations, none to five in a city, have no way in to either platform: their only path runs along or over the railway itself.
- The arrow of a step on a stair is tilted to lie along it.

## As built, step 3

- `src/street/overnames.ts` finds the places, `src/map/overnames3d.ts` draws them. A name is on each open side of a raised station's deck or
  viaduct over every street and footpath that goes under, except by the entrance itself, which has the name already, and over motorways.
- The arrow points straight at the entrance, to the nearest eighth of a turn, as whoever reads the sign sees it. What lies behind them is
  shown as left or right, whichever side it is on.

## As built, step 3

- `src/street/overnames.ts` finds the places, `src/map/overnames3d.ts` draws them. A name is on each open side of a raised station's deck or
  viaduct over every street and footpath that goes under, except by the entrance itself, which has the name already, and over motorways.
- The arrow points straight at the entrance, to the nearest eighth of a turn, as whoever reads the sign sees it. What lies behind them is
  shown as left or right, whichever side it is on.

## To plan after this: island platforms

The user's suggestion, to save space: one platform between the two tracks, with a single stair from the footbridge. The tracks have to
spread apart round it, so it is a change to how the track is laid out. First for stations where the footbridge has no room (South
Drumfield in city 3), or where the two platforms are hemmed in.

## As built, step 4

- Loading a city takes as long as before, as do the first scene and the people in it. At a station the first scene takes some 10 to 20 ms
  longer (at worst about 150), for its bridge, and stepping into street view there up to 70; the next ones take as long as before.
- Checked in six more cities (21, 22, 34, 77, 901, 1211232): every way at the stations tried can be walked.
