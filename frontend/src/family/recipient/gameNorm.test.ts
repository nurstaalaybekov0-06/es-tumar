import { describe, expect, it } from "vitest";

import type { Schemas } from "@/api/client";

import { mainValue, normBand } from "./gameNorm";

function result(day: number, span: number, excluded = false): Schemas["GameOut"] {
  const d = new Date(Date.UTC(2026, 8, 1 + day)).toISOString().slice(0, 10);
  return {
    id: `g${day}`, game: "sequence", local_day: d, started_at: `${d}T04:00:00Z`, finished_at: `${d}T04:05:00Z`,
    counts_for_index: true, metrics: { span },
    context: excluded ? { assisted: false, excluded_from_index: true, excluded_reason: "unwell" } : null,
  };
}

describe("игры: основная метрика и полоса нормы", () => {
  it("метрики: длина, точность в %, время в секундах", () => {
    expect(mainValue("sequence", { span: 6 })).toBe(6);
    expect(mainValue("pairs", { efficiency: 0.667 })).toBe(67);
    expect(mainValue("trail", { duration_ms: 41_250 })).toBe(41.3);
    expect(mainValue("trail", {})).toBeNull();
  });

  it("полоса — по дням 3–21 без исключённых; меньше 5 наблюдений — нет полосы", () => {
    const early = [result(0, 9), result(1, 9)]; // привыкание
    const window = [5, 6, 5, 6, 5, 6].map((s, i) => result(2 + i, s));
    const band = normBand("sequence", [...early, ...window, result(10, 1, true), result(30, 2)]);
    expect(band?.low).toBeCloseTo(5.5 - 0.5477, 2);
    expect(band?.high).toBeCloseTo(5.5 + 0.5477, 2);
    expect(normBand("sequence", [...early, ...window.slice(0, 4)])).toBeNull();
  });

  it("если наблюдений недостаточно, продлевает окно до пятого результата в пределах 60 дней", () => {
    const initial = [result(0, 9), result(2, 5), result(4, 5), result(15, 5), result(20, 5)];
    expect(normBand("sequence", [...initial, result(59, 5), result(60, 9)])).toEqual({ low: 4.5, high: 5.5 });
    expect(normBand("sequence", [...initial, result(30, 5, true), result(60, 5)])).toBeNull();
  });

  it("для времени использует логарифмическую шкалу нормы и переводит границы в секунды", () => {
    const sessions = Array.from({ length: 7 }, (_, day) => ({ ...result(day, 0), game: "trail", metrics: { duration_ms: 40_000 } }));
    const band = normBand("trail", sessions);
    expect(band?.low).toBeCloseTo(40 * Math.exp(-0.05));
    expect(band?.high).toBeCloseTo(40 * Math.exp(0.05));
  });
});
