# Universities: Design

## Intent

Each city gets universities: extended campuses of named buildings with a central core, living beside and among the
city's ordinary buildings and businesses. They are landmarks the detective game can send people to, and (in project 2)
where students live and staff work. The transport network serves them: a bus route ends at each campus core, a subway
route bends to put a station there where one passes within reach, and nearby stops take the university's name.

This closes out project 1 (city + map). Earlier designs deferred it: the journey planner design ("the underground can
then be routed past a campus"), and the tram and bus designs ("universities as anchors, later").

## Already decided (user, in this conversation)

- **What a university is:** an extended campus of buildings with a central core. It lives beside and among other
  buildings and businesses, not walled off.
- **Two models,** after the University of Glasgow and the University of Strathclyde:
  - **Old university (Glasgow):** a landmark core in an inner suburb just out from the centre, its campus spreading
    into the surrounding terraces and tenements.
  - **Merged university (Strathclyde):** just off the city centre, grown from several former colleges merged together:
    a looser cluster of buildings among city-centre blocks.
- **Named buildings:** every university building has its own name and use: departments and halls of residence.
- **Approach A (user picked):** universities are built into the buildings stage. Campus sites are chosen before
  streets are named; university buildings are placed before ordinary ones, which fill in around them. This changes the
  plots, addresses and homes of every city; the generator version goes up.
- The rest of this design (below) was proposed in the conversation and confirmed ("looks right").

## Goals

- **How many:** a full-size city (size 15000) gets one of each: an old university and a merged university. Small maps
  (below about size 9000) get one. Generation never throws; a city where a site cannot be found gets fewer
  universities (possibly none on the smallest maps), never an error.
- **Where:**
  - The old university sits in an inner housing district (tenement, terrace or villa type) just out from the centre,
    preferring the city's west and rising ground where the terrain offers it.
  - The merged university sits at the edge of the centre district, on the side away from the old one where there is
    a choice.
- **Core:** a few blocks' worth of large university buildings around one main building. For the merged university, two
  or three small cores close together, one per former college.
- **Spread:** beyond the core, individual university buildings replace some ordinary buildings on nearby streets,
  thinning out with distance (a few hundred metres for the old university; tighter for the merged one).
- **Buildings, per campus:**
  - one **main building** at the core (per college core, for the merged university);
  - **departments:** about 8–15 buildings for the old university, 6–10 for the merged one. A building is named after
    its subject ("Chemistry Building") or after a person ("Boyd Orr Building"), and may house more than one
    department;
  - a **library**, a **students' union** and a **sports centre**;
  - **halls of residence:** named blocks with homes in them ("Murano Street Halls"). Some sit at the campus edge,
    one or two a short walk out in nearby housing districts.
- **City name (user):** each city gets a name of its own, generated from its seed in the style of the district names
  (never a real Glasgow name). It is stored on the `City` and shown on the map page beside the seed.
- **University names (user):** the first, oldest university is named after the city: "University of <city>". Others
  take a regional name, as Strathclyde is named after its region. **My call:** the regional name is built from the
  main river ("University of Strath<river stem>"; never a real Glasgow name), falling back to a seeded region
  word from the name pools when there is no river. The merged university's colleges keep their founding history
  ("Royal College", a founder's surname). Building names use the existing name pools.
  The merged university's buildings keep their colleges' names ("Royal College Building", "Anderson Building").
- **Addresses:** every university building gets an address on its street by name, like a school or church today
  ("Chemistry Building, University Avenue").
- **Street names:** campus sites are landmarks for street naming, so a street at or near the core can be named after
  the university (e.g. "University Avenue", "College Street"), as streets are named after stations and rivers today.
- **Homes and workplaces:** halls hold dwellings (so project 2 can put students in them); departments, the main
  building, library, union and sports centre hold business units (workplaces, so project 2 can place staff). The
  city's resident calibration continues to hit its target.
- **Map:**
  - University buildings are drawn in a campus colour, distinct from shops, civic and housing.
  - Clicking one shows its name, its university, its use and (for departments) the departments it houses.
  - The university's name is drawn as a place label over the core at suitable zooms.
  - Search finds a university by name, a building by name, and a department by subject ("Chemistry"), each leading
    to the building.
- **Transport:**
  - A bus route ends at each campus core (each college core counts as one campus for this; at least one route per
    university).
  - Where a subway route passes within its existing anchor reach of a core, it places a station there, named after
    the university. A campus is a subway anchor like a shopping area.
  - Tram and bus stops near a core take the university's name, in the same slot as station names today (one stop per
    name per mode, as now).
- **Deterministic,** like everything else: same seed, same city.

## Non-goals

- Students, staff and who lives in which hall: that is project 2.
- Street-view building looks: project 3.
- Colleges of further education, art schools, hospitals and other institutions.
- Term times, timetables or opening hours.
- Moving or reshaping districts or streets to make room for a campus (the campus fits into the street network it
  finds).

## Anti-goals

- A campus walled off in its own district or street pattern (the user ruled this out).
- University buildings shaped like ordinary houses: a department in a terraced-house plot, a library the size of a shop.
- A campus that reads as one big blob or a single plot rather than many named buildings among the city.
- Breaking the existing guarantees: plots never overlap roads, water, rail or each other; every plot is addressed and
  walkable; transit stops stay walkable; generation never throws.
- Fake-looking names: a university named after a real Glasgow institution, or departments that don't exist.

## Constraints

- Determinism rules: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed),
  total-order sorts, seeded randomness from `src/core/rng`, no `process.env`.
- `src/map` must not import `src/gen/transit`.
- Real Glasgow names stay out (`REAL_GLASGOW` in `src/gen/namedata.ts`).
- `GENERATOR_VERSION` goes up (to 10).
- Generation time at full size stays roughly where it is (a few seconds).

## Approaches considered

- **A. Build into the buildings stage (picked by the user).** Sites chosen before street naming; core and campus
  buildings placed in the plot stage before ordinary plots, as schools, churches and the shopping hub are today.
  Proper building sizes, campus mixed into the city, streets can be named after it. Cost: every city's plots and
  homes change.
- **B. Convert ordinary buildings afterwards.** Keeps today's cities byte-identical, but buildings keep ordinary sizes,
  a real core means merging whole blocks (looks patched), and it comes too late to name streets. Rejected.
- **C. A campus district of its own.** Walls the campus off, the opposite of what the user described, and reshapes
  districts and streets everywhere. Rejected.

## How it fits the generator today

- Plot stage order (`src/gen/plots.ts`): open spaces, shopping hub, stations, schools and churches, high streets, the
  frontage walk, infill. University placement goes in before the high streets and frontage walk, after stations.
- Special plots today: `placeCivic` in `src/gen/plotsites.ts` places schools and churches on local streets with sizes
  from `SPEC` in `src/gen/plotspec.ts`; `NAME_ONLY` types in `src/gen/addressing.ts` are addressed by name and never
  demolished by footpaths.
- Street naming takes landmarks (stations, canals, rivers) in the naming step of `src/gen/city.ts`.
- Units (`src/gen/units.ts`) give dwellings and business units by building type; residents are calibrated to a target.
- Subway anchors (`src/gen/transit/underground.ts`): rail stations and shopping areas, with a priority order. Bus
  routes (`src/gen/transit/bus.ts`) are chosen by demand, radials to the centre and cross-town to district centres.
  Stops near stations take their names via `freeStationName` (`src/gen/transit/stops.ts`).

## Calls made in writing this up (proposed, for the user to check)

- **Halls:** a hall's dwelling is a shared student flat of 4–6 study bedrooms; each hall records its bed count as well
  as its dwellings, so project 2 can place students by bed. Students count as residents: halls are fixed blocks, and the
  existing calibration levers (tenements, flats, towers) absorb them so the city still hits its resident target.
- **Small maps:** the old university if a site is found, otherwise the merged one. On full-size maps each kind is tried
  in that order and a failed site simply leaves that kind out.
- **Buses:** at least one bus route ends at each university's main core; every college core of the merged university
  has a bus stop within a short walk. A stop by the main core takes the university's name; stops by the other college
  cores take their college's name (e.g. "Royal College").
- **Subway:** a campus core is an anchor ranking with the shopping hub (above high streets and parades, below rail
  stations). It never displaces a rail station. Where the subway can't reach a core, the campus is served by bus only.
- **Stop naming order:** a station's name first, then a campus name, then cross streets, as now.
- **City name on the page:** shown beside the seed in the existing header; nothing else in the UI changes for it.
- **Version:** a clean break at version 10; cities regenerate from their seed, and nothing saved needs migrating.

## Left to the builder

- The exact site-scoring rule (how "inner", "west", "rising ground" and "edge of the centre" are weighed), within the
  where-rules above.
- How the core is laid out on the streets it finds (which blocks, how the main building is found a big enough
  frontage), and how the spread thins with distance.
- New building types and plot sizes (e.g. a `university` type with uses, and `halls`), and how a building's
  university, use and departments are recorded on the `City` (e.g. a `universities` list referencing plot ids).
- The subject list and the name patterns, within the naming goals above.
- Dwelling counts for halls and business units for the other buildings.
- The campus colour, the place-label zooms, and how search ranks university results.
- Which bus route (new or bent) ends at each core, provided coverage stays at or above the current test floor.
- Small-map thresholds, provided generation never throws.
