import type { Schemas } from "@/api/client";

export const GAME_KEYS = ["sequence", "pairs", "trail"] as const;
export type GameKey = (typeof GAME_KEYS)[number];
export const DAY_MS = 86_400_000;
const WARMUP_DAYS = 2;
const NORM_WINDOW_DAYS = 21;
const MAX_NORM_WINDOW_DAYS = 60;
const MIN_NORM_RESULTS = 5;

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Основная метрика игры для графика (ТЗ 6.1): длина цепочки, точность в %, время в секундах. */
export function mainValue(game: GameKey, metrics: Record<string, unknown>): number | null {
  if (game === "sequence") return number(metrics.span);
  if (game === "pairs") {
    const e = number(metrics.efficiency);
    return e == null ? null : Math.round(e * 100);
  }
  const ms = number(metrics.duration_ms);
  return ms == null ? null : Math.round(ms / 100) / 10;
}

const SD_FLOOR: Record<GameKey, number> = { sequence: 0.5, pairs: 5, trail: 0.05 };

function normValue(game: GameKey, metrics: Record<string, unknown>): number | null {
  if (game === "sequence") return number(metrics.span);
  if (game === "pairs") {
    const efficiency = number(metrics.efficiency);
    return efficiency == null ? null : efficiency * 100;
  }
  const duration = number(metrics.duration_ms);
  return duration != null && duration > 0 ? Math.log(duration / 1000) : null;
}

/**
 * Оценка полосы по доступной истории (ТЗ 8.6.3). API игр не возвращает серверную норму и дату её сброса.
 */
export function normBand(game: GameKey, results: Schemas["GameOut"][]): { low: number; high: number } | null {
  const observations = results
    .filter((r) => r.counts_for_index && !r.context?.excluded_from_index)
    .flatMap((r) => {
      const value = normValue(game, r.metrics);
      return value == null ? [] : [{ day: Date.parse(r.local_day), value }];
    })
    .sort((a, b) => a.day - b.day);
  const first = observations[0];
  if (!first) return null;
  const usable = observations.filter((o) => o.day >= first.day + WARMUP_DAYS * DAY_MS && o.day < first.day + MAX_NORM_WINDOW_DAYS * DAY_MS);
  const initial = usable.filter((o) => o.day < first.day + NORM_WINDOW_DAYS * DAY_MS);
  const values = (initial.length >= MIN_NORM_RESULTS ? initial : usable.slice(0, MIN_NORM_RESULTS)).map((o) => o.value);
  if (values.length < MIN_NORM_RESULTS) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
  const width = Math.max(sd, SD_FLOOR[game]);
  return game === "trail" ? { low: Math.exp(mean - width), high: Math.exp(mean + width) } : { low: mean - width, high: mean + width };
}
