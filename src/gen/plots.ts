import { PlotWorld } from './plotworld';
import { placeOpenSpaces } from './plotopen';
import { placeCampuses } from './plotcampus';
import { placeCivic, placeEmployers, placeHub, placeStations } from './plotsites';
import { collectShopping, infillGaps, planHighStreets, walkFrontage } from './plotstreets';
import type { PlotCtx, PlotResult } from './plotspec';

export type { PlotCtx, PlotResult } from './plotspec';

/**
 * Building plots along every street frontage, plus parks and shopping areas.
 *
 * Order matters, because each step claims ground the next ones must avoid: open spaces, the
 * shopping hub, stations, university campuses, schools and churches, large employers and secondary schools, the high-street plan, the
 * frontage walk, then infill. Plots come back without address numbers (Task 11) and with temporary ids.
 */
export function buildPlots(seed: number, ctx: PlotCtx): PlotResult {
  const w = new PlotWorld(seed, ctx);
  placeOpenSpaces(w);
  placeHub(w);
  placeStations(w);
  placeCampuses(w);
  placeCivic(w);
  placeEmployers(w);
  planHighStreets(w);
  infillGaps(w, walkFrontage(w));
  return { plots: w.plots, openSpaces: w.openSpaces, shopping: collectShopping(w) };
}
