# Second station exits: design

**Intent.** A surface railway station has one path, to a street on one side of its line. People on the other side, and the
subway station there, can be 2 km away on foot though they are 200 m apart. Give such a station a second way out on the
far side. Approved by the user on 24 December 2026 ("Run with your design").

**What was found** (seeds 1, 2, 4, 1211232 at 15000): 164 of 237 surface stations have a street node within 300 m in a
straight line that is over 600 m on foot. The cause is the railway itself, not riverside footpaths, as the station entrances
spec wrongly says; that sentence is to be corrected.

## Goals
- A surface station with a street node within 300 m in a straight line, but over 600 m on foot, gets one second way out
  to the nearest such node, at most 450 m long.
- Where that way goes along an existing street or footpath (another station's exit included), it uses it: new path is
  laid only for the parts with none, and none runs beside one (within their half widths) beyond what a junction needs.
  The 450 m and the 600 m are for the whole way.
- Trams and buses are planned on the roads as they stood before, so their routes and stops do not move.
- The path avoids buildings, water, motorways, road bridges and surface railway track. Within 24 m of the station it may
  cross the station's own line: that is the way out on the far side, on the level.
- New path bends round buildings, the station's own included. No building is removed or changed for it. Where nothing fits, the station stays as it is.
- The map, street view and journey planner show and use it like any other footpath.
- Where such a node lies across the station's line from its first path, the way out goes to one of those if any path fits;
  only otherwise to the nearest on either side. (Added after the final review: 17 of 210 exits had left the far side cut off.)

## Non-goals and limits
- No new crossings away from stations; no footbridge or underpass model; no change to landings or river footbridges.
- Stations, subway routes, tram stops, entrances, plots and house numbers do not move. Bus and tram routes do not use
  footpaths; bus stops may shift slightly at most.
- One second exit per station, even where more than one area is cut off.

## Approaches
1. **Second path round buildings, at every cut-off station** (chosen). A short grid search from the station. Prototype
   on seven cities: 171 of 180 cut-off stations get one; median path about 175 m, longest 320 m. Culfield to Culfield
   West falls from 2,265 to 207 m, Kirk to Kirk West from 2,857 to 200, Drumlaw to Drumlaw from 1,984 to 416.
2. Straight second path only. Simpler, but misses Culfield and about a third of the others, or clears buildings.
3. Only the three worst stations. Least change, but leaves the same fault at some 160 others.

## How it fits
- It runs at the end of the `entrances` stage, after the subway is planned and every entrance has its building, and before
  dwellings are counted. So stations stay where they are, and the paths go round the new entrance buildings.
- Stations are taken in rail node order; each sees the paths made before it, so two never build the same link.
- The station's `Transfer` keeps its road node, which the second path starts from. No new transfer record.
- `GENERATOR_VERSION` 13. `CaseState.v` 4: walking times change, so older saves show the "no longer matches" prompt.
- Generation at 15000 stays within 3% of main.

## Left to the builder
The search's grid and data structures, and how the path is straightened, as long as the rules above hold.
