import { describe, expect, it } from "vitest";

import { alertTone, clockTone, domainTone, indexTone, signalTone, TONE_CLASS } from "./levels";

describe("цвета кабинета: без красного для когнитивных показателей (ТЗ 6, 8.6.5)", () => {
  it("индекс, домены, тест часов — зелёный / жёлтый / оранжевый", () => {
    const tones = [
      ...(["green", "yellow", "orange"] as const).map(indexTone),
      ...(["normal", "slightly_below", "notably_below"] as const).map(domainTone),
      ...(["ok", "attention", "concern"] as const).map(clockTone),
    ];
    expect(new Set(tones)).toEqual(new Set(["ok", "mild", "notable"]));
    expect(tones).not.toContain("urgent");
  });

  it("красный — только «Срочно сегодня» и тревоги безопасности", () => {
    expect(signalTone("visit")).toBe("notable");
    expect(signalTone("urgent")).toBe("urgent");
    expect(alertTone("sos", "critical")).toBe("urgent");
    expect(alertTone("decline", "critical")).not.toBe("urgent");
    expect(alertTone("clock_drop", "warning")).toBe("mild");
    expect(TONE_CLASS.urgent).toContain("bg-danger");
    expect(TONE_CLASS.notable).not.toContain("danger");
  });
});
