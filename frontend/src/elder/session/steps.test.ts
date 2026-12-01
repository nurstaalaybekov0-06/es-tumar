import { describe, expect, it } from "vitest";

import { checkSteps, missingCheckSteps, practiceSteps, progressSteps, stepsReport } from "./steps";

describe("ежедневное занятие (ТЗ 8.5)", () => {
  it("вступление → самочувствие → sequence → pairs → trail → «До завтра»", () => {
    expect(practiceSteps("independent")).toEqual(["intro", "wellbeing", "sequence", "pairs", "trail", "done"]);
  });

  it("«С поддержкой» — сначала вопрос о родственнике", () => {
    expect(practiceSteps("supported")?.slice(0, 2)).toEqual(["assisted", "intro"]);
  });

  it("«Под присмотром» — недоступно", () => {
    expect(practiceSteps("supervised")).toBeNull();
    expect(checkSteps("supervised")).toBeNull();
  });

  it("точки прогресса — самочувствие и три игры", () => {
    expect(progressSteps(practiceSteps("supported")!)).toEqual(["wellbeing", "sequence", "pairs", "trail"]);
  });
});

describe("ежемесячная проверка (ТЗ 8.5, шаги 1–9)", () => {
  it("до фазы 7 — без речи и настроения", () => {
    expect(checkSteps("independent")).toEqual(["intro", "wellbeing", "memorize", "orientation", "clock", "recall", "done"]);
    expect(checkSteps("independent", { moodDue: true })).not.toContain("mood");
  });

  it("с фазой 7 — речь до вспоминания, настроение только раз в 3 месяца", () => {
    expect(checkSteps("independent", { phase7: true })).toEqual([
      "intro", "wellbeing", "memorize", "orientation", "clock", "speech", "recall", "done",
    ]);
    expect(checkSteps("independent", { phase7: true, moodDue: true })?.slice(-3)).toEqual(["recall", "mood", "done"]);
  });

  it("«С поддержкой» — сначала вопрос о родственнике", () => {
    expect(checkSteps("supported")?.[0]).toBe("assisted");
  });
});

describe("отчёт сессии", () => {
  it("пройденные — done, остальные и шаги фазы 7 — skipped; служебные шаги не попадают", () => {
    const steps = checkSteps("supported")!;
    const report = stepsReport(steps, new Set(["assisted", "intro", "wellbeing", "memorize", "orientation"]), {
      extra: missingCheckSteps(steps),
    });
    expect(report).toEqual({
      wellbeing: "done",
      memorize: "done",
      orientation: "done",
      clock: "skipped",
      recall: "skipped",
      speech: "skipped",
      mood: "skipped",
    });
  });

  it("несохранённый результат — skipped", () => {
    const steps = practiceSteps("independent")!;
    expect(stepsReport(steps, new Set(["wellbeing", "sequence"]), { failed: new Set(["sequence"]) })).toEqual({
      wellbeing: "done",
      sequence: "skipped",
      pairs: "skipped",
      trail: "skipped",
    });
  });
});
