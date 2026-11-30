import { describe, expect, it } from "vitest";

import { GUEST_EDUCATION, levelView } from "./result";

describe("levelView (ТЗ 8.1.8)", () => {
  it("обычный уровень", () => {
    expect(levelView({ level: "attention", level_text: "Есть небольшие неточности", education_note: null })).toEqual({
      tone: "attention",
      text: "Есть небольшие неточности",
      note: null,
    });
  });

  it("образование < 5 лет: уровня нет, вместо него текст про образование", () => {
    const view = levelView({ level: null, level_text: "При небольшом опыте учёбы…", education_note: null });
    expect(view.tone).toBe("neutral");
    expect(view.text).toBe("При небольшом опыте учёбы…");
  });

  it("образование неизвестно: уровень с припиской", () => {
    const view = levelView({ level: "ok", level_text: "Ошибок почти нет", education_note: "Результат зависит от образования" });
    expect(view).toEqual({ tone: "ok", text: "Ошибок почти нет", note: "Результат зависит от образования" });
  });
});

describe("варианты образования гостя (ТЗ 7.1)", () => {
  it("пять вариантов; «не учился» и «1–4» — меньше 5 лет, «не хочу отвечать» — без значения", () => {
    expect(GUEST_EDUCATION.map((e) => e.key)).toEqual(["none", "y1_4", "y5_9", "y10plus", "skip"]);
    const years = Object.fromEntries(GUEST_EDUCATION.map((e) => [e.key, e.years]));
    expect(years.none).toBeLessThan(5);
    expect(years.y1_4).toBeLessThan(5);
    expect(years.y5_9).toBeGreaterThanOrEqual(5);
    expect(years.y10plus).toBeGreaterThanOrEqual(10);
    expect(years.skip).toBeNull();
  });
});
