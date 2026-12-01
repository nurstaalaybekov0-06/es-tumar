import type { Schemas } from "@/api/client";

export const GAME_KEYS = ["sequence", "pairs", "trail"] as const;
export type GameKey = (typeof GAME_KEYS)[number];

/** Основная метрика игры для графика (ТЗ 6.1): длина цепочки, точность в %, время в секундах. */
export function mainValue(game: GameKey, metrics: Record<string, unknown>): number | null {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (game === "sequence") return n(metrics.span);
  if (game === "pairs") {
    const e = n(metrics.efficiency);
    return e == null ? null : Math.round(e * 100);
  }
  const ms = n(metrics.duration_ms);
  return ms == null ? null : Math.round(ms / 100) / 10;
}

const SD_FLOOR: Record<GameKey, (mean: number) => number> = {
  sequence: () => 0.5,
  pairs: () => 5,
  trail: (mean) => mean * 0.05,
};

/**
 * Полоса личной нормы для графика — как в ТЗ 8.6.3: учитываемые результаты первых 21 дня без первых 2 дней,
 * не меньше 5; иначе — нет полосы. Только для показа: индекс считает сервер.
 */
export function normBand(game: GameKey, results: Schemas["GameOut"][]): { low: number; high: number } | null {
  const counted = results
    .filter((r) => r.counts_for_index && !r.context?.excluded_from_index)
    .sort((a, b) => a.local_day.localeCompare(b.local_day));
  const first = counted[0];
  if (!first) return null;
  const start = new Date(first.local_day).getTime();
  const day = (r: Schemas["GameOut"]) => (new Date(r.local_day).getTime() - start) / 86_400_000;
  const values = counted
    .filter((r) => day(r) >= 2 && day(r) < 21)
    .map((r) => mainValue(game, r.metrics))
    .filter((v): v is number => v != null);
  if (values.length < 5) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
  const width = Math.max(sd, SD_FLOOR[game](mean));
  return { low: mean - width, high: mean + width };
}
