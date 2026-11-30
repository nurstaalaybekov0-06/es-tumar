import { describe, expect, it } from "vitest";

import { EDUCATION_OPTIONS, educationKey, educationYears } from "./education";

describe("образование: категории мастера ↔ число лет (ТЗ 6.1, 8.1.8)", () => {
  it("каждая категория даёт число лет, «не знаю» — null", () => {
    expect(EDUCATION_OPTIONS.map((o) => [o.key, educationYears(o.key)])).toEqual([
      ["none", 0],
      ["y1_4", 3],
      ["y5_9", 7],
      ["y10_11", 11],
      ["y12plus", 13],
      ["unknown", null],
    ]);
  });

  it("порог 5 лет (тест часов) не смешивает категории", () => {
    expect(educationYears("y1_4")).toBeLessThan(5);
    expect(educationYears("y5_9")).toBeGreaterThanOrEqual(5);
  });

  it("обратное отображение — та же категория, в том числе на границах", () => {
    for (const { key, years } of EDUCATION_OPTIONS) expect(educationKey(years)).toBe(key);
    expect([1, 4, 5, 9, 10, 11, 12, 30].map(educationKey)).toEqual([
      "y1_4", "y1_4", "y5_9", "y5_9", "y10_11", "y10_11", "y12plus", "y12plus",
    ]);
  });
});
