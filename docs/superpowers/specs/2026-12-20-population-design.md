# Population and Homes — Design (Project 2 of 4)

Date: 2026-12-20

## Why this exists

The detective game (project 4) has the player start from one person and follow connections (family, workmates,
neighbours, clues found in homes) up a hidden network. The network has to hide in a crowd, and every thread the player
pulls has to lead somewhere real and consistent: if a woman's brother lives across town, his home must agree he is her
brother; if she works at an office, the office must have her on its staff. Project 1 built the stage (about 355,000
homes and 18,500 business units on a full-size map, with an estimated 750,000 residents). Project 2 fills it with
people.

## The call the user made

**Every person is real and linked, city-wide** (chosen over linking only the people near the hidden network). Any
thread holds, at the cost of building a register of every resident with the city. The user then approved the design
below as proposed ("run with your design").

## Workplaces (the user's calls, after the builder check)

- **Every business unit is a named business with a trade** (e.g. "Baird & Co, solicitors", a newsagent, a joiner's
  workshop), chosen over treating a whole building as one workplace. A person card names the employer and the job.
  Workmates are the people at the same business, so a shop in the shopping centre is its own workplace, not one with
  all 30 shops. Schools, churches, stations and university buildings are each one named workplace. The trade fits the
  building (shops get retail trades, industrial units and warehouses get trade and distribution, offices get
  professional and office work) and, for shops, the shopping street they stand on. Business names are invented and
  plausible; no real firms.
- **The city gains the big employers it lacks** (chosen over jobs with no fixed place, or a lower employment rate): one
  or two hospitals, council offices (a city chambers near the centre plus a few local offices), a police station for
  every few districts, a fire station or two, and bus and rail depots. Each is a real building on the map with an
  address, so every job is a place the player can visit. These are added in the city's buildings stage, the same way
  schools and churches are, and appear on the map and in search.
- **Every worker has a workplace on the map.** Staff sizes stay plausible for each kind (a newsagent a handful, a
  hospital hundreds to a few thousand); the large employers take the jobs the small units can't. The employment rate
  stays plausible for a city (exact rate left to the builder).

## Goals

- **A register of every resident, built with the city.** Every person has a name, sex, age, a home (a dwelling in a
  plot), a role in their household, and an occupation: a job at a real workplace, a place at a school or university,
  retired, or not working.
- **Links that hold from both ends:**
  - **household:** the people in the same dwelling;
  - **family across homes:** parents, adult children and siblings who live in other homes in the city;
  - **workmates:** people with the same workplace;
  - **schoolmates and fellow students:** children at the same school, students at the same university;
  - **neighbours:** derived on demand from the homes in the same building and the next buildings along the street
    (not stored).
- **Detail inside each home, made on demand.** When a home is opened, its floor plan (rooms with sizes and layout) and
  its furniture and everyday belongings are generated from the dwelling's own seed, the same every time. Belongings
  reflect the household (a child's bedroom, a student's desk, a pensioner's sitting room).
- **On the existing map:**
  - clicking a building lists who lives there, grouped by flat or house;
  - clicking a person shows a person card: age, job and workplace, home, household, relatives elsewhere, workmates;
    each one is a link that flies the map to that home or workplace;
  - clicking a workplace lists its staff;
  - search finds people by name;
  - a simple top-down floor plan of a home can be opened from its panel.
- **Same rules as project 1:** the same seed always gives the same people on every machine.

## Non-goals

- The hidden network, leads, clues and story: project 4. Project 2 supplies the people and places they hang on.
- Daily routines, time passing, where people are at a given hour.
- Personalities, relationships beyond family and work (friends, enemies, affairs), criminal records.
- Portraits, 3D interiors, street view: project 3.
- Shops' and offices' interiors (only homes get floor plans here).

## Anti-goals (a failure even if it works)

- **A crowd that looks generated:** every surname the same handful, a 9-person household in a bedsit, a 25-year-old
  with a 20-year-old child, everyone in a district the same age, a 400-person staff in a corner shop.
- **Threads that go nowhere:** a relative or workmate shown in the card who can't be reached, or a link that holds from
  one end only.
- **A slower or heavier map:** generation noticeably slower, or the map no longer smooth.
- **Stored per-room detail:** floor plans and belongings must be made on demand, not kept for every home.

## Constraints

- Runs in the browser, TypeScript, in the same codebase and generation worker.
- Deterministic as in project 1: seeded random numbers only, no engine-dependent maths, stable sorts, each stage its
  own sub-seed. The generator version goes up; old seeds' populations may change.
- **Stable person ids (my call):** a person's id comes from their home (plot id, dwelling index) and their place in
  the household, never from array order, so a change elsewhere doesn't renumber everyone.
- **Cost (my call):** the register adds no more than about 3 seconds to a full-size city (today about 7.4 s) and is
  held compactly (columns of numbers, names as indices into name lists), not as 750,000 objects. It is built in the
  worker and handed to the page without copying.
- The population replaces the 2.1-people-per-home estimate: the city's resident count becomes the real head count. The
  calibration that sizes the city's homes keeps working against the same target, so total residents stay about
  650,000–800,000.

## Approaches

- **A. Full register up front, home interiors on demand (chosen).** Every person and every link is made with the city;
  only floor plans and belongings wait until a home is opened. Every thread holds. Cost: several seconds and some
  memory at generation.
- **B. People on demand per home, links only near the hidden network.** Cheap, but links can't hold from both ends for
  ordinary people, so a sharp player finds dead threads. The user ruled this out.
- **C. Register on demand per district.** Build a district's people only when the player first goes there. Lower
  start-up cost, but family and work links cross districts, so building one district needs others anyway; it saves
  little and complicates everything.

## The shape of the work (my calls; algorithms left to the builder)

1. **Households.** Each dwelling gets a household whose make-up fits the building and district: one-room tenement flats
   and city flats lean to singles, sharers and young couples; terraces, semis and villas to families and older couples;
   housing schemes and estates to families and single parents. Hall beds each hold one student. Ages, sexes and
   household roles are plausible within a household (a parent at least about 18 years older than their child).
2. **Names.** Given names chosen by birth decade and sex; surnames drawn from a large Scottish-style list with a
   realistic spread (common names common, many rare ones). Children usually share a parent's surname; couples
   sometimes differ. Ordinary real first names and surnames are fine; no famous real people.
3. **Family across homes.** Some adults have parents, adult children or siblings elsewhere in the city, made by pairing
   younger households with older ones of a fitting age (and often the same surname). Both ends record the link.
   Roughly half or more of adults should have at least one relative in another home (exact rate left to the builder).
4. **Work and study.** Every workplace (each named business, school, church, station, university building and new
   large employer) gets a staff count that fits its kind and size.
   Working-age adults are given jobs mostly near home, with a commuting share further away; job titles fit the
   workplace (a teacher at a school, a lecturer or librarian at a university building). Children go to a school in or
   near their district; students study at a university (those in halls at that hall's university). Total jobs match
   the working population at a plausible employment rate.
5. **Homes on demand.** Given a dwelling, produce its floor plan (rooms with types, sizes and positions fitting the
   building: a tenement flat's room-and-kitchen or two-room layout, a semi's two floors) and furniture and belongings
   per room, reflecting the household living there.
6. **New large employers.** Hospitals, council offices, police and fire stations, bus and rail depots placed in the
   buildings stage, each named and addressed (see Workplaces).
7. **Map.** Building, person and workplace panels with links; people in search; a floor plan view.

Left to the builder: the distributions, the pairing method, staff-size rules, job title lists, the floor plan method
and its drawing, the panel layout, and how the work is split into slices.
