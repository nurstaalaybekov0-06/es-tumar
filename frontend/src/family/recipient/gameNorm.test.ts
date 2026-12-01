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
});
