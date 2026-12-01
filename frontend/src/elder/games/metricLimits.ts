// Границы GameResultIn (backend/app/schemas/sessions.py).
const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_INTERVAL_MS = 60_000;
export const MAX_ERRORS = 10_000_000;
export const MAX_PAIR_MOVES = 1000;

export function durationWithinLimits(ms: number): number {
  return Math.min(MAX_DURATION_MS, Math.max(1, Math.round(ms)));
}

export function averageInterval(intervals: readonly number[]): number {
  const mean = intervals.reduce((sum, ms) => sum + ms, 0) / (intervals.length || 1);
  return Math.min(MAX_INTERVAL_MS, Math.max(1, Math.round(mean * 10) / 10));
}
