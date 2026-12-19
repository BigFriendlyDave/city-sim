# Stop Names on the Map (Stage 2, closing piece): Design

Date: 2026-12-18
Builds on: `2026-12-09-water-and-transport-design.md` (stage 2: "Stops are labelled at street zoom") and the merged
subway, tram and bus slices on `main` at `dd0aeba`.

## Why

Stage 2's last unmet goal. Rail stations are named on the map from zoom 5; subway, tram and bus stops have markers but
no names, so the network can only be read by clicking markers or searching. Names let the user read the network at a
glance.

## What the user sees

- **Subway and tram stops:** named from zoom 5 (as stations), beside the marker, in the stations' small bold blue text.
  Like station names they are placed before street names and win any overlap.
- **Bus stops:** named from zoom 6, beside the stop ring, in smaller plain text in the bus colour. They are placed
  **after** street names (user: "street names first"), so they only appear where streets leave room and never push a
  street name off.
- **No repeats:** a stop whose name is already shown within 150 m (a station of that name, or another stop) is not
  labelled again; the "Finfield" bus stop beside Finfield Station shows only the station's name.
- Search, the stop panel and journeys are unchanged.

## Goals

- Every subway and tram stop on screen at zoom ≥ 5, and every bus stop on screen at zoom ≥ 6, gets its name unless
  the space is taken (by a higher-priority label) or the same name is already shown within 150 m.
- Order of placement: water, districts, stations, subway and tram stops, streets, bus stops. House numbers keep their
  own overlap check, as today.
- Labels never overlap each other (the existing overlap check).

## Non-goals

- Changing station labels, street labels, markers, search or the panel.
- Labels at whole-city zoom, rotated labels, or labels that move to the other side of a marker to fit.

## Anti-goals

- Street names disappearing because of bus stops.
- The same name shown twice side by side.
- A visible slowdown when panning at street zoom (over a thousand bus stops at full size).

## Approaches

- **A. In the existing label pass (chosen; the only sensible way).** Stop names join `drawLabels`, sharing its overlap
  check: subway and tram after stations, buses after streets.
- **B. Painted into the map tiles (rejected).** Tiles are cached squares: names could not give way to street names,
  would be cut at tile edges, and could not follow "streets first".
- **C. A separate layer on top (rejected).** It would cover street names instead of giving way to them.

## Decided

- Zooms: subway and tram names from 5 (the station-name zoom); bus names from 6 (my call, accepted with the write-up:
  at 6 bus stops are about 380 px apart, at 5 about 190 px and names would mostly not fit).
- Priority: stations, then subway and tram stops, then streets, then bus stops (user: street names first).
- Repeat distance: 150 m, the network's interchange walk (my call).

## Left to the builder

- Exact font sizes, colours and offsets within the stated style (stations' bold blue for subway and tram; smaller plain
  text in the bus colour for buses).
- Order among stops of one kind when space is short (a total order, e.g. busiest first, then id).
- How stops are found within the view (a spatial index built once per network).
