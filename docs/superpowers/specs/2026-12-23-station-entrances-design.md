# Station entrances: design

## Why

At seed 1211232 the subway station Glenfield underground has its map marker drawn where its platform is, and that spot is on top of a villa (4 Douglas Road). It has no building. Its "entrance" is a bare street corner at the end of Fir Crescent, about 90 m away, joined to the marker by a dashed line.

Every subway station works this way, and so does every underground stop on the low-level railway. Surface railway stations already get their own building (`placeStations`, `src/gen/plotsites.ts`).

The user wants subway stations to have a real entrance in the street, either their own building or one shared with a tenement, the way Cessnock station's entrance is set into a tenement row in Glasgow. The goal is a streetscape that reads true, on the map, in the street view and in the game.

## Goals

- Every subway station and every low-level underground station has one entrance building on a street frontage, close to its platform.
- In tenement streets the entrance is the ground floor of a tenement or a shop-with-flats; its flats stay above. Elsewhere it is a small single-storey building on a plot of its own.
- No station marker or entrance sits on a home or any other building. The marker is drawn at the entrance building.
- The entrance is a workplace with a few staff, has an address, and opens the station when clicked.
- The street view shows it: a sign over the door, in the tenement front or on the small building.

## Non-goals

- No change to surface railway stations, tram stops or bus stops.
- No change to subway route shapes, spacing or count beyond what siting before buildings requires.
- No interiors, platforms or stairs in the street view or the floor plans.
- No second entrance per station.

## Anti-goals (failure even if it "works")

- An entrance far from its platform: more than 60 m (scaled by size/15000) except by the widened fallback (at most 120 m ×k), or across water or a rail line.
- A home displaced or overlapped silently. Homes simply are not placed where the entrance went; nothing is removed after placement.
- A tenement entrance that loses its flats or address numbering, or breaks the floor plans of the flats above.
- The page seeing transit data before the transit stage (the city is sent before transit runs, `onCity` in `src/gen/city.ts`).

## Constraints

- **Determinism rules** for `src/gen`, `src/transit`, `src/people`, `src/homes`, `src/street` and `src/game`:
  - trig only via dmath;
  - no `Math.random`, `Date` or `process.env`;
  - seeded rng or hashes;
  - every sort a total order.
- **Import bans stay as they are.**
- **City output changes for every seed,** as plots near stations move. Golden hashes are updated deliberately in one commit, with the reason. Saved game cases for a seed then show the existing "no longer matches" prompt; that is accepted.
- **Generation time stays within 5%** of today at 15000.
- **No real Glasgow names.** Cessnock is only the inspiration.

## Approaches

1. **Site subway stations inside the plots stage, then build entrances like surface stations (chosen).**
   - Station sites are worked out before homes are placed, and each entrance claims its frontage first. The transit stage reuses the same sites for routes.
   - It costs a reordering inside generation, but it is the only way an entrance can be a real building without demolishing anything.
2. **Keep subway planning in the transit stage and retrofit an existing building as the entrance.**
   - This is cheaper, but the city has already been sent to the page by then, and suburbs often have no suitable building near the platform. Rejected.
3. **Move only the marker to the nearest building or street.**
   - This fixes the overlap but gives no entrance building, which is what the user asked for. Rejected.

## Design

### Siting moves earlier

The underground station sites (`planUnderground`'s siting, `src/gen/transit/underground.ts`) are computed inside the plots stage:
- after the shopping hub, stations, campuses, civic buildings, employers and the high-street plan, since its anchors use shopping areas, rail stops and campus cores;
- before the frontage walk and infill, which place homes.

The transit stage takes those sites as given and only builds routes, tracks and timings. Underground rail nodes (low-level) already have fixed positions so their entrances are claimed earlier, in `placeStations` (see Fallbacks).

**Builder's call:** if the high-street plan is not available before homes are placed, use the shopping streets as planned at that point, so the anchors keep the same meaning.

### Choosing the entrance

For each site, look for frontage within 60 m (×k) of the platform, on the same bank and not across rail.

- **Tenement neighbourhood** (districts whose housing is tenements, the city centre, the shopping hub, or a high street; my call, since central stations then read like Cessnock rather than pavilions among offices): the entrance is a tenement or shop_with_flats placed at that frontage, with its ground floor given to the station.
  - It takes one unit (my call): in a shop_with_flats, the shop unit; in a tenement, one ground-floor flat. That flat's door label is dropped, and the other flats keep their current labels. `subUnits` (`src/gen/units.ts`) is reworked so that one ground-floor door can be skipped.
  - Its flats above are unchanged, and it keeps its street number.
  - The address reads "<Name> subway station, <number> <Street>".
- **Otherwise:** a new building type `underground_entrance` goes on its own plot.
  - It is small and single-storey: frontage about 10–14 m, depth 8–12 m. **Builder's call:** the exact ranges in `SPEC`.
  - It is name-only, like surface stations, and its address reads "<Name> subway station, <Street>".
- **Fallbacks:** if neither fits within 60 m, widen to 120 m (×k).
  - A subway site that still has nothing is nudged along its ring or crossing line, as siting already does, and tried again.
  - Low-level stations have fixed positions, so their entrances are claimed early, in `placeStations` before campuses and civic buildings, where frontage is nearly always free. Their last resort is a free-standing building attached to the nearest street, the way surface stations already fall back (my call).
  - A test asserts every station gets an entrance at every test seed and size.

### The workplace

Each entrance is one business:
- kind `station`;
- trade "subway station", or "railway station" for low-level stops;
- 3–8 staff;
- named after the station.

In a tenement it is that plot's ground-floor business unit.

### Naming (my call)

- One new building type covers both, `underground_entrance`, with a `line: 'subway' | 'rail'` carried by the plot.
- Subway entrances read "<Name> subway station" and show a "SUBWAY" sign.
- Low-level entrances read "<Name> Station" and show the railway sign style.

### Transfers and walking

The `station_entrance` transfer's road node is the entrance building's door node, the same way surface stations get theirs. Journeys walk to the building.

### The map

- The station marker is drawn at the entrance building, not at the platform, and the dashed line goes.
- Tunnels are drawn as today.
- Clicking the entrance or the marker shows the station panel, with its street from the entrance's address.
- In the building panel, a tenement with an entrance lists the station among its businesses.

### The street view

- An `underground_entrance` is a low pavilion with a lit sign reading "SUBWAY" and the station name over the door.
- A tenement with an entrance gets the same sign over one ground-floor bay, in place of a shop front or window.
- **Builder's call:** the colours, using the street view's existing sign style.

### Homes and people

- Tenement dwellings are numbered as today; the ground-floor unit given to the station is simply not a dwelling.
- Floor plans for that close are unchanged above the ground floor.
- People are generated from the plots as now, so the station's staff come from the existing job allocation.

## Testing

- **No overlap:** for seeds 1, 2, 4 and 1211232 at sizes 3000, 4000 and 15000, every subway and low-level station has exactly one entrance building, within 60 m (or the widened reach) of its platform, and no plot footprint overlaps another.
- **Regression:** seed 1211232, Glenfield underground's entrance is a building, and no station marker position falls inside a home plot.
- **Tenement share:** at least one tenement-district station uses a tenement entrance and at least one suburban station uses `underground_entrance`, at 15000. The tenement keeps its flats above.
- **Workplace:** each entrance has a `station` business with 3–8 staff.
- **Journeys:** journey planner tests still pass, with walking to the entrance building.
- **e2e:** the map shows the subway marker on its entrance building, and the street view at an entrance shows the sign.
- **Determinism and import-ban tests** pass. Golden hashes are updated in one commit.

## Left to the builder

- Exact `SPEC` sizes.
- How the siting code is split between plots and transit.
- Sign colours.
- Low-level entrances follow the same neighbourhood rule as subway entrances.

## Amendment (found while planning; replaces the parts named)

**Why:** subway siting reads the finished shopping areas, the rail stops' entrances and the road graph. The first needs the placed plots; the other two come from the transfers stage, which runs after plots. So siting cannot run inside the plots stage as approach 1 says.

**Replaces "Siting moves earlier", approach 1's ordering, and the "nothing is removed after placement" anti-goal:**
- A new `entrances` stage runs after `transfers` and before `units`. No dwellings, residents or businesses exist yet, and the city has not been sent to the page.
- It runs the subway planner unchanged, then gives each station its entrance. Measured on 11 seed/size pairs, the planner's stops are identical at this point to today's, so stations and routes do not move.
- Where an entrance needs ground, it takes free frontage, a gap site or car park, or open ground; a single house plot (villa or detached) only where none of those is within reach. A house plot becomes the station before it ever holds a dwelling.
- The rest of the city keeps its buildings. Only plots that become entrances change type. Unit calibration, businesses and residents may still shift slightly across the city.

**Replaces "Choosing the entrance" (rule and fallbacks):**
- Reach is 60 m, then 120 m, and is not scaled by city size, since buildings are not.
- Within 60 m the order is: the nearest tenement or shop_with_flats (this is what "tenement street" means in practice, the centre included); free frontage; gap site or car park.
- Between 60 and 120 m the nearest of those three kinds together is taken.
- Docks and industrial districts often have no homes, so they mostly get the small building.
- If none of those is within 120 m: a small building on open ground within 120 m of the platform, with the nearest street as its address. (Agreed after Task 1: closeness to the station matters more than fronting a street.)
- Only then a villa or detached plot, within 60 m and then 120 m. (Agreed after the final review: a house is kept wherever anything else fits.)
- Beyond 120 m: the nearest free frontage within 250 m, then open ground within 250 m. As a very last step, any free dry ground, so that no city fails to generate. Stations are never nudged.

**Replaces "Transfers and walking":** the entrance's road node is the nearest walkable node to the door that can be walked to from the station's old entrance node, with no water between it and the door or platform and no surface track between it and the door; only where no node passes is the old one kept. An interchange with a rail stop (150 m walk) may be lost by this. Accepted: at three of the 113 stations in seeds 1, 2, 4 and 1211232 at 15000 the walk to the former neighbour becomes about 2-3 km round, because the railway lies between the old corner and the new node, and the walk goes round to the next crossing (cut-off surface stations have since been given a second path across the line: see `2026-12-24-station-exits-design.md`). Trams and buses are still planned from the old nodes, so their stops do not move.

**Journeys:** a journey end at a station's door, or inside its own entrance building, starts or ends at that station: it never boards another because of how the point snaps to a road. A host's plot itself (its centre, travel in a case, a resident's home) snaps as any building does. Every underground stop is boarded from and alighted to its door; the walk between the door and its road node is timed at walking speed and drawn, at both ends, for any journey using the station. A change between lines below ground is not charged, and the way from door to platform is not timed.

**Saved cases:** `CaseState.v` becomes 3, so every older save shows the "no longer matches" prompt rather than sometimes loading against different people.
