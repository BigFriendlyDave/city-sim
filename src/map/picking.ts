import { bbox, pointInPolygon } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, Plot } from '../model/types';

const CELL = 100;

/** Plot under a world point, or null (water, roads, open space and the outside have no plot footprint). */
export function makePicker(city: City): (p: Vec2) => Plot | null {
  const grid = new SpatialGrid<Plot>(city.size, CELL);
  for (const pl of city.plots) grid.insert(pl, bbox(pl.footprint));
  return (p) => {
    if (!(p.x >= 0 && p.y >= 0 && p.x <= city.size && p.y <= city.size)) return null;
    for (const pl of grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })) {
      if (pointInPolygon(p, pl.footprint)) return pl;
    }
    return null;
  };
}
