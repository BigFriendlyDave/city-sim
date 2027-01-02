# Island platforms, and the stations that are cut off

## Why

The user: to save space, one platform between the two tracks, with a single way on to it. And a few stations have no way in from the street.

## Approaches

1. Only where a platform is missing: one or two in a city.
2. Wherever a line ends and there is room (chosen). People walk on past the buffers, so they need no footbridge.
3. Everywhere: stations on the way would need a bridge still, and most of the new footbridges would go.

## Steps

1. Spread the tracks and build the platforms. 2. Passengers and the viewer on them. 3. Ways in to the stations that are cut off: long paths
are walked, and paths that cross the line stay on one side of it where there is room. 4. Speed, full tests, review.

## As built, step 1

- `src/street/islands.ts` finds the place: `islandOf` a station, `wideBy` how much further out an edge's tracks are at a point. Everything
  that has to do with the tracks asks that: trains (`outAt`), rails, wires, masts, trees, fences, lamps.
- An island is two platforms back to back, each as one beside a line on its own track's side, so that doors, boards and riders need no
  rules of their own. Its roof, in place of the canopy over the line, is on posts down its middle.
- 41 of the 52 stations in 7 cities where a line ends have one, 3 to 7 in a city. At the others a path runs where it would be, or the
  railway runs along the edge of the map. Corcross in city 22, on the way, has none: its path comes to the line where the platform would be,
  and so it is at every station on the way. They are left as they were.
- The ends of lines are at the edge of the map. Trains came into being and went there; where there is an island they now turn round,
  as at the big stations, as often as before.

## As built, step 2

- There is no track before an island's buffers (`beforeTrack`), so people walk there, between the buffers and up the slope: passengers by
  `accessesOf` as at any platform, and the viewer by `stationWays`, which goes round the platform, along one side and back along the other.
- Where a single line ends, its trains come in to one platform and the other in turn (`inTurns`): its service is parted in two, each with
  every other train. What goes to a depot, and when, stays as it was.
- Two of the 41 cannot be come to yet: Aberholm in city 22 and North Hillfoot in city 77, whose paths are very long (step 3).

## As built, step 3

- `src/street/pathways.ts`, called when the city is laid out for the map (`relay`): where a station's path runs along the railway or over
  it and there is no way from it to any platform, the path is laid again between the same two places. It stays on one side of the line, 13 m
  or at least 9 m from it, clear of houses, streets and water, and comes straight up to the station. Journeys are drawn along it (`rewalk`).
- Paths of up to 1500 m are walked; it was 900.
- In 7 cities 24 stations had a platform that nobody could come to, or none at all. 15 of them are well now.
- Left: East Lanwell (1), South Pitloan (2), South Banbank (5): the line runs so close to the edge of the map, or to the path, that there is
  no room between. East Halford (22): another line is in the way. South Drumfield (3): one platform, the other is cut off by the river.
  Millholm and Fernbrae (433): no room for a platform. South Clachmains and North Holm (433): below the street, with a stair to one platform.

## Step 4: speed

- Laying the paths again added 1 to 1.5 s when a city is made; now about 0.8 s. Only paths that run near the line are looked into, and a
  footbridge asks only about what is near it, which takes half the time and gives the same bridges.
- In street view scenes are no slower than before, and the first look at the people of a station is quicker: how near one has to come before
  a station's people are worked out now depends on how long its path is.

## The last stations

- A survey of 24 cities found 29 of 1,330 stations with a platform that nobody could walk to, or none; now 8 are left. What was in the way, and what is done:
  - A platform across the line that starts nearer to the station counted as if it took up both sides: `beyond` tells which side it is on.
    Many paths that were laid again for that reason now stay as they were generated.
  - Where a line ends, a path may come in past the buffers, where there is no track, if it can come no other way (`NO_TRACK`).
  - Paths may be 2000 m long, and those from a stair below the street 200 m; but none leaves the map, as a few did.
  - Paths right beside the line go from there, so that there is room for a platform, or for a footbridge where one platform is cut off.
  - Where a railway lies between the station and the street that its path comes from, another path is laid from the nearest street on its own
    side, up to 900 m (`wayRound`). The old one stays, for the journeys that were planned along it.
- Left, in those cities: Hillfoot (6), Rutherfield (7), Fernbrae and West Holm (433), where a street and the railway cross at the very edge of
  the map; East Eastergate (10) and Banmoss (13), shut in by a motorway; Glenrig (16), between the river and the railway; East Carness Central (16), which has no platforms.

### Where the paths end

- In the data every path to a station goes to its middle, which is on the rails. In street view it now ends where people leave it for a platform
  (`waysAt` in `bridgeways.ts`), and the rest of the way is drawn as a path of its own: to the platform's slope, and from there to a stair of the
  footbridge that ends on the ground. The viewer goes the same way, at stations without a footbridge too.
- Only where paths come from both sides and there is no footbridge do they go over the line, on boards.
- A path that leads to no platform ends 6 m from the rails. Journeys and the map still go by the paths as they are in the data.
