# Big stations above the street

**Why:** at Finfield Central the platforms follow two lines that meet at an angle, and the tracks run through each other. The player
expects all platforms side by side, and gave Glasgow's main station as the model: a station raised over the street, with every platform
parallel and the lines splitting up outside it.

**Measured (12 cities, size 15000):** of 20 stations where lines from different sides end, 10 have the arched building
(street/termini.ts) and 10 do not, because streets or buildings leave no clear ground for it. In a trial all 10 fit if they are raised.

**Approaches:** (a) raised, lines leaving at both ends: fits all 10, chosen. (b) Side by side below the street: fits at least 5.
(c) Raised, all lines leaving at one end: fits none, as they come from opposite sides.

**Design**
- One raised deck with a pair of tracks for each line and a platform on each side, high enough for a tram and its wires to go under
  (7 m over the highest ground there). Streets and paths pass beneath it. Only where the arched building does not fit on the ground.
- The lines leave on brick viaducts and come down over 130 m or more before they meet anything that they have to be level with.
- A glazed arch over the platforms; an entrance at street level, with stairs up.
- Trains turn round there as in the other big stations.
- Nothing generated changes: people, journey times and cases are as before. Arched and sunken stations stay as they are.

**Steps:** 1. deck, viaducts, tracks, platforms, trains. 2. roof, entrance, stairs, and walking up. 3. people, clocks, boards, depots,
and the gap in the railings of sunken stations. 4. speed, full tests, review.

## As built, step 1

- Where the arched building fits nowhere on the ground, `planOf(..., raised)` in `src/street/termini.ts` looks again for a place over
  the streets. All 10 such stations in the 12 cities have one; the other 10 are as they were.
- `hall.up` holds the height of the deck and how each line comes down (`Rise`). `riseAt` gives a line's height over the ground, and
  `dipAt` is less than 0 there, so tracks, trains, wires, masts and depots follow it without more.
- The lines come down over 130 to 240 m. They stay up over every street (6.9 m or more from street to rails), path and river on the way.
- `src/street/raised.ts` works out the walls, which stop beside whatever goes under, the deck and the parapets;
  `src/map/decks3d.ts` draws them. Lamps, tram poles and trees under the deck are left out.
- A street's bridge that has no railway or water under it any more is drawn as plain street (`grounded`).
- Until step 2 there is no way up, and nobody waits there.
- Laying out a city that has such a station takes longer; that is for step 4.

## As built, step 2

- The roof and its walls are those of the arched building, drawn from the deck up.
- The entrance is a building 4.6 m deep against the side wall (`entranceOf` in `src/street/hall.ts`, drawn by `src/map/entrance3d.ts`):
  a hall at street level with three doors, the name and a clock, and a broad stair inside it, up along the wall to an opening on to the
  nearest platform. All 10 stations have room for it beside them; `planOf` looks for that, one way along the wall or the other, so two
  of them moved by up to 70 m.
- `hallWays` leads the walk in at the doors, up the stairs and along every platform, round the ends of the tracks as before.
- The map shows the entrance building beside the roof. Nobody uses the stairs until step 3.

## As built, step 3

- People come in at the doors, many stop at the boards in the hall, and climb on the left of the rail (`inHall` in
  `src/street/riders.ts`). Those who get off come down the other side. All 10 stations have them at every pair of tracks.
- The departures and arrivals boards are in the entrance hall as well as on the platforms; the clock is over the name.
- The path to the doors had better not come from where two roads meet (`AT_CORNER`): at one station nobody could turn off there.
- A railway more than 3.3 m over a street no longer keeps people off it (`levelWith` in `src/street/walkers.ts`).
- Trains reach their depots without a jump in height; nothing had to change there.
- Sunken stations: the railing now goes right up to each bridge (it stopped up to 1 m short) and round the corner where two walls meet.

## As built, step 4

- A city with a raised station takes 0.2 to 0.9 s longer to load than before there were any (it was up to 1.5 s). `cheapest` in
  `src/street/termini.ts` gives a place up as soon as it cannot be one of the twelve that are looked at closely, and a line is
  walked once. The layouts are the same as without that, in 18 cities.
- On the map, raised stations and their tracks are drawn over the streets (`src/map/raisedruns.ts`), until a line is half way down.
- Lamps, tram poles and trees are left out under the decks, where there is no room for them.

## Afterwards: ways across between platforms

Asked for by the user, as a piece of work of its own after the four steps: ordinary stations with a platform on each side of the
tracks get a way across for people on foot, a footbridge or a subway as fits the place. The big stations' floor already joins
their platforms round the ends of the tracks. It needs a design of its own first.
