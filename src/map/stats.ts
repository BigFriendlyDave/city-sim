import type { City } from '../model/types';

/** Appended to the stats line while the timetables (network or planner) have failed for the current city. */
export const TRANSIT_FAILED_NOTE = ' · timetables unavailable';

/**
 * The stats line and whether the current city's timetables failed. The failure outlives later rewrites of the
 * line (the people register arriving, say) and is forgotten only when a new city starts.
 */
export interface StatsLine {
  /** A new city: forget the failure. */
  reset(): void;
  /** The timetables failed for this city; `message` is the reason (shown as a tooltip). */
  fail(message: string): void;
  /** Whether the timetables failed for this city. */
  failed(): boolean;
  /** The tooltip: the failure's reason, or empty. */
  title(): string;
  /** The line for a city's stats, with the failure note when the timetables failed. */
  text(stats: City['stats']): string;
}

export function makeStatsLine(): StatsLine {
  let failed: string | null = null;
  return {
    reset() { failed = null; },
    fail(message) { failed = message; },
    failed: () => failed !== null,
    title: () => failed ?? '',
    text(s) {
      const line = `${Math.round(s.residents).toLocaleString('en-GB')} residents · ${s.dwellings.toLocaleString('en-GB')} dwellings · ${s.plots.toLocaleString('en-GB')} plots · generated in ${(s.genMs / 1000).toFixed(1)} s`;
      return failed === null ? line : line + TRANSIT_FAILED_NOTE;
    },
  };
}
