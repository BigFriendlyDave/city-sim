# Street view: fixes and a more realistic look

**Why:** street view looks wrong on slopes and flat everywhere. The user asked to tidy it up, then for it to be "slightly more
realistic", and approved both parts below.

**Measured in seed 1211232 at 15000:** 18,458 of 169,824 doors stand more than 1 m above the ground (the floor is set by the
highest corner). All 597 warehouses draw black (a window texture 0 px wide). 9,942 of 98,448 pavement sample points are under the
drawn grass (a pavement takes its road's height). Side walls carry the front's window count whatever their length.

## Part 1: fixes
- **Floor:** the highest drawn ground at the building's doors (at the two front corners if it has none), and never more than 2 m
  below its highest corner. Walls still run down to the lowest corner. This leaves about 1,090 doors over 1 m up.
- **Steps:** a door 0.25 to 2 m above the ground gets steps down to it. Higher ones (about 440) stay as they are.
- **Warehouses:** plain walls and one large loading door on the front.
- **Pavements:** each edge of the pavement lies on the drawn ground, never under it. Bridges stay flat.
- **Windows:** each wall gets its own count from its length, at the front wall's spacing. A wall under 2 m has none.
- **Footpaths:** labelled "Footpath" where they have no street name, and drawn as pale gravel.

## Part 2: realism
- Window frames, and glass that is lighter towards the top as if it reflects sky. Front doors in a small set of colours.
- Light brick, stone, render, slate, tile, grass, tarmac and paving textures, drawn in code. No image files.
- Kerbs, and a broken white line down the middle of main roads only.
- Trees in parks and cemeteries and round the edges of playing fields. Hedges or low walls in front of terraces, semis, detached
  houses and villas that are set back from the pavement, with a gap at each door.
- A sky that fades towards the horizon and meets the fog's colour.

## Limits
- Looks only: the city, journeys, saved cases, `GENERATOR_VERSION` and `CaseState.v` do not change. Buildings keep their present
  storeys, roofs and wall colours.
- The same place always looks the same, from any viewpoint.
- A step takes no longer than now: median click-to-frame within 10% of main.
- Not now: shadows, parked cars, people, weather, night.

## Approaches
1. **Textures drawn in code on the present blocks (chosen):** small download, tints with the present colours, quick on a phone.
2. **Photo textures:** more lifelike, but a much larger page, and image rights to settle.
3. **Detailed 3D models:** best close up, far too heavy for 500 buildings in a scene.

My calls: the 2 m limits, the texture strength, the door colours and the hedge sizes.
