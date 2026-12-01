import { describe, expect, it } from "vitest";

import { EMOJI_POOL } from "../games/emoji";
import { acceptedParts, acceptedSeasons, localParts, scoreOrientation, seasonOf, yearOptions } from "./orientation";
import { RECALL_SETS, recallGrid, recallMetrics, recallSet } from "./recall";

describe("ориентация: сезоны с допуском 14 дней (ТЗ 8.20)", () => {
  it.each([
    [{ year: 2026, month: 12, day: 1 }, ["winter", "autumn"]],
    [{ year: 2026, month: 12, day: 14 }, ["winter", "autumn"]],
    [{ year: 2026, month: 12, day: 15 }, ["winter"]],
    [{ year: 2027, month: 2, day: 14 }, ["winter"]],
    [{ year: 2027, month: 2, day: 15 }, ["winter", "spring"]],
    [{ year: 2027, month: 2, day: 28 }, ["winter", "spring"]],
    [{ year: 2027, month: 3, day: 1 }, ["winter", "spring"]],
    [{ year: 2027, month: 3, day: 15 }, ["spring"]],
    [{ year: 2026, month: 8, day: 18 }, ["summer", "autumn"]],
    [{ year: 2026, month: 11, day: 17 }, ["winter", "autumn"]],
    [{ year: 2026, month: 11, day: 16 }, ["autumn"]],
  ] as const)("%o → %o", (date, expected) => {
    expect(acceptedSeasons(date)).toEqual([...expected].sort((a, b) => ["winter", "spring", "summer", "autumn"].indexOf(a) - ["winter", "spring", "summer", "autumn"].indexOf(b)));
  });

  it("сезон по месяцу", () => {
    expect([1, 3, 6, 9, 12].map(seasonOf)).toEqual(["winter", "spring", "summer", "autumn", "winter"]);
  });
});

describe("ориентация: части суток с допуском 1 час", () => {
  it.each([
    [3, 59, ["night"]],
    [4, 0, ["morning", "night"]],
    [5, 0, ["morning", "night"]],
    [6, 0, ["morning", "night"]],
    [6, 1, ["morning"]],
    [11, 0, ["morning", "day"]],
    [13, 1, ["day"]],
    [16, 30, ["day", "evening"]],
    [21, 0, ["evening", "night"]],
    [23, 1, ["night"]],
    [0, 0, ["night"]],
  ] as const)("%i:%i → %o", (h, m, expected) => {
    expect(acceptedParts(h, m)).toEqual(expected);
  });
});

describe("ориентация: подсчёт", () => {
  const at = localParts(new Date("2026-12-01T03:30:00Z"), "Asia/Bishkek"); // вторник 1 декабря, 09:30

  it("местное время подопечного", () => {
    expect(at).toEqual({ year: 2026, month: 12, day: 1, weekday: 2, hour: 9, minute: 30 });
  });

  it("5 из 5 и ошибки с названиями вопросов; соседний сезон в допуске засчитан", () => {
    expect(scoreOrientation({ weekday: 2, month: 12, year: 2026, season: "autumn", part_of_day: "morning" }, at)).toEqual({ score: 5, wrong: [] });
    expect(scoreOrientation({ weekday: 3, month: 11, year: 2026, season: "summer", part_of_day: "evening" }, at)).toEqual({
      score: 1,
      wrong: ["weekday", "month", "season", "part_of_day"],
    });
  });

  it("год: текущий ±2", () => {
    expect([...yearOptions(2026)].sort()).toEqual([2024, 2025, 2026, 2027, 2028]);
  });
});

describe("«Запомни картинки» (ТЗ 8.2)", () => {
  it("6 наборов по 9 разных картинок из пула", () => {
    expect(RECALL_SETS).toHaveLength(6);
    for (const set of RECALL_SETS) {
      const all = [...set.targets, ...set.distractors];
      expect(all).toHaveLength(9);
      expect(new Set(all).size).toBe(9);
      for (const e of all) expect(EMOJI_POOL).toContain(e);
    }
  });

  it("цели соседних наборов не повторяются (и по кругу)", () => {
    for (let i = 0; i < RECALL_SETS.length; i += 1) {
      const a = RECALL_SETS[i]!.targets;
      const b = RECALL_SETS[(i + 1) % RECALL_SETS.length]!.targets;
      expect(a.filter((x) => b.includes(x))).toEqual([]);
    }
  });

  it("наборы чередуются по номеру проверки", () => {
    expect(recallSet(0)).toBe(RECALL_SETS[0]);
    expect(recallSet(7)).toBe(RECALL_SETS[1]);
    expect(recallSet(1)).not.toBe(recallSet(2));
  });

  it("сетка — те же 9 картинок; попадания считаются по целям", () => {
    const set = recallSet(2);
    expect([...recallGrid(set)].sort()).toEqual([...set.targets, ...set.distractors].sort());
    expect(recallMetrics([set.targets[0], set.targets[1], set.distractors[0]!], set, 9000)).toEqual({ hits: 2, duration_ms: 9000 });
  });
});
