# Street View — Design (Project 3 of 4, slice 1: outdoors)

Date: 2026-12-20

## Why

The detective in project 4 follows leads from person to person and from home to home. The map shows where a place
is. Street view gives a sense of what it is: arriving at an address and seeing the tenement close, the shop sign, the
tram stop. The original plan's promise for this project is "drop to ground level anywhere and look around in 3D".

## What the user decided

- **Stepping, not free walking.** The player moves from spot to spot along the street, as in Google Street View.
- **"Run with your design":** the design below was approved as proposed.

## How the player meets it

- **Getting in:** click any street on the map, or "Street view" in a building panel, to drop to eye level (about
  1.7 m above the ground) at the nearest point on that street. A building panel's link drops you on the pavement in
  front of the building, facing it.
- **Looking around:** drag to turn and tilt the view. The arrow keys turn it too.
- **Moving:**
  - Click the road ahead, or an arrow drawn on the road, to step about 10 m along the street.
  - At a junction there is one arrow per street leaving it.
  - Wherever you stand, a small label shows the street name and the house numbers on each side.
- **What you see:**
  - **Buildings:**
    - Each building is raised from its plot footprint, with a height, roof and colour chosen for its type.
    - Tenements are 3–4 storeys of red or blond sandstone, with rows of windows and a numbered close door.
    - Terraces and villas have pitched roofs. Towers and offices are tall and flat-topped. Gap sites are empty
      ground.
  - **Shops:** they carry their business names on fascia signs.
  - **Streets:** they have their width, pavements, and street-name signs at corners.
  - **Transport and water:** tram tracks and stops, railways and stations, the river, the canal and bridges, placed
    where the map puts them, on ground that follows the real terrain heights.
- **Leaving:** a "Map" button returns to the map, centred where you are standing.

## Rules

- **Determinism:** the same seed gives the same street view. Every look detail (storeys, colours, door positions,
  sign text) comes from the plot seed through the seeded rng, under the same rules as `src/gen` (trig via dmath, no
  `Math.random`, no `Date`).
- **Nothing stored:** the city and its hashes do not change, and `GENERATOR_VERSION` does not change. The scene is
  built on demand.
- **Near the viewer only:** only what is within about 250 m of the viewer is built, and it is rebuilt as you step. A
  full city has around 350,000 plots, which cannot all be drawn at once.
- **Speed:** one step must feel quick, with the new scene ready in well under a second on an ordinary laptop.
- **No real names:** no real firms, famous people or real Glasgow names, the same as everywhere else in the project.
- **Inside the page:** it must run inside the artifact page as everything else does: one browser page, no server.

## Approaches

- **A. A small 3D library (three.js) in the page, with the scene built from the city data in the worker (chosen,
  my call).** This is the standard way to draw 3D in a browser. The worker already holds the city, so it can send
  the nearby buildings' shapes. Cost: the page bundle grows by roughly 150–200 KB compressed.
- **B. Hand-written WebGL.** Smaller, but this means writing our own camera, lighting and geometry code. That is a
  lot of work for no gain the player would see.
- **C. Pre-rendered pictures (photographs-style panoramas made offline).** These cannot be made for a city
  generated in the browser from any seed, so this approach is ruled out.

## Non-goals for this slice

- Going inside homes in 3D. Floor plans exist from project 2, so this is a later slice.
- People, cars and trams moving about; weather; day and night.
- Free walking or driving.

## Anti-goals

- **A same-everywhere city:** a street view where every street looks alike defeats the purpose. Building types and
  districts must read differently at a glance.
- **Lies about the map:** anything the map shows at a spot (a station, a bridge, the canal) must be where street view
  shows it. The two must never disagree.

## Left to the builder

- Exact storey heights, roof shapes, colour palettes and window spacing per type.
- How building shapes are packed and sent from the worker.
- The pavement width, how steep ground is handled under a building, and the arrow style.
- How the far distance fades: fog, or a plain horizon.
