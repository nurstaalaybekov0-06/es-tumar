import { describe, expect, it } from "vitest";

import {
  addTime, effectiveTimes, emptyForm, fromReminder, parseTime, toBody, validate, withKind, drugRow, type Reminder,
} from "./form";

const REMINDER: Reminder = {
  id: "m1", recipient_id: "r1", kind: "medication", title: "Утренние таблетки", dose_note: "1 белая",
  drugs: [{ name: "Амлодипин", dose: "5 мг" }], times: ["08:00", "20:00"], days_of_week: [1, 3, 5],
  requires_confirmation: false, escalate_after_min: 45, active: true, photo_url: null, voice_url: null,
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
};

describe("время напоминания (ТЗ 8.7.1: чипы HH:MM, 24 часа)", () => {
  it.each([
    ["08:00", "08:00"], ["8:00", "08:00"], [" 8.05 ", "08:05"], ["0730", "07:30"], ["730", "07:30"], ["23:59", "23:59"], ["0:00", "00:00"],
  ])("«%s» → %s", (raw, expected) => {
    expect(parseTime(raw)).toBe(expected);
  });

  it.each(["", "24:00", "12:60", "8", "8:0", "08:000", "8 утра", "-1:00", "08-00", "١٢:٠٠"])("«%s» — ошибка", (raw) => {
    expect(parseTime(raw)).toBeNull();
  });

  it("добавляет по порядку, без повторов и не больше 12", () => {
    expect(addTime(["20:00"], "8:00")).toEqual({ times: ["08:00", "20:00"] });
    expect(addTime(["08:00"], "8:00")).toEqual({ times: ["08:00"], error: "duplicate" });
    expect(addTime(["08:00"], "25:00")).toEqual({ times: ["08:00"], error: "invalid" });
    const twelve = Array.from({ length: 12 }, (_, i) => `${String(i + 8).padStart(2, "0")}:00`);
    expect(addTime(twelve, "07:00").error).toBe("tooMany");
  });

  it("набранное, но не добавленное время учитывается при сохранении", () => {
    expect(effectiveTimes({ ...emptyForm(), timeDraft: "9:30" })).toEqual({ times: ["09:30"] });
    expect(effectiveTimes({ ...emptyForm(), times: ["09:30"], timeDraft: "09:30" })).toEqual({ times: ["09:30"] });
    expect(effectiveTimes({ ...emptyForm(), times: ["09:30"], timeDraft: "9:3" }).error).toBe("invalid");
    expect(effectiveTimes(emptyForm()).error).toBe("required");
  });
});

describe("умолчания и проверка формы", () => {
  it("лекарство: подтверждение включено, 30 минут, каждый день", () => {
    const form = emptyForm("medication");
    expect(form.requiresConfirmation).toBe(true);
    expect(form.escalateAfter).toBe("30");
    expect(form.days).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(form.active).toBe(true);
  });

  it.each(["meal", "water", "gas", "custom"] as const)("%s: подтверждение по умолчанию выключено", (kind) => {
    expect(emptyForm(kind).requiresConfirmation).toBe(false);
    expect(withKind(emptyForm("medication"), kind).requiresConfirmation).toBe(false);
  });

  it("смена типа не трогает флажок, который человек менял сам", () => {
    const touched = { ...emptyForm("meal"), requiresConfirmation: true, confirmationTouched: true };
    expect(withKind(touched, "water").requiresConfirmation).toBe(true);
    expect(withKind({ ...emptyForm("medication"), requiresConfirmation: false, confirmationTouched: true }, "medication").requiresConfirmation).toBe(false);
  });

  it("пустая форма: нужны название и время", () => {
    expect(validate(emptyForm())).toEqual({ title: "required", times: "required" });
  });

  it("дни, минуты 10–180 (только с подтверждением) и препараты", () => {
    const base = { ...emptyForm(), title: "Таблетки", times: ["08:00"] };
    expect(validate(base)).toEqual({});
    expect(validate({ ...base, days: [] }).days).toBe("required");
    expect(validate({ ...base, escalateAfter: "9" }).escalateAfter).toBe("range");
    expect(validate({ ...base, escalateAfter: "181" }).escalateAfter).toBe("range");
    expect(validate({ ...base, escalateAfter: "1e2" }).escalateAfter).toBe("range");
    expect(validate({ ...base, escalateAfter: "180" }).escalateAfter).toBeUndefined();
    expect(validate({ ...base, escalateAfter: "", requiresConfirmation: false })).toEqual({});
    expect(validate({ ...base, drugs: [drugRow("", "5 мг")] }).drugs).toBe("nameRequired");
    expect(validate({ ...base, drugs: [drugRow("", "")] })).toEqual({});
    expect(validate({ ...base, title: "x".repeat(81) }).title).toBe("tooLong");
    // У других типов препараты не проверяются: при сохранении они отбрасываются.
    expect(validate({ ...base, kind: "meal", drugs: [drugRow("", "5 мг")] })).toEqual({});
  });

  it("границы API для календаря и текста, включая символы вне BMP", () => {
    const base = { ...emptyForm(), title: "💊".repeat(80), times: ["08:00"] };
    expect(validate(base)).toEqual({});
    expect(validate({ ...base, title: `${base.title}💊` }).title).toBe("tooLong");
    expect(validate({ ...base, doseNote: "\0" }).doseNote).toBe("invalid");
    expect(validate({ ...base, drugs: [drugRow("Препарат", "5\0 мг")] }).drugs).toBe("invalid");
    expect(validate({ ...base, times: ["8:00"] }).times).toBe("invalid");
    expect(validate({ ...base, times: Array.from({ length: 13 }, () => "08:00") }).times).toBe("tooMany");
    expect(validate({ ...base, days: [1, 7, 8] }).days).toBe("invalid");
    expect(validate({ ...base, days: [1, 7, 2.5] }).days).toBe("invalid");
  });
});

describe("тело запроса", () => {
  it("лекарство с препаратами, набранным временем и подтверждением", () => {
    const form = {
      ...emptyForm(), title: "  Утренние таблетки ", doseNote: " ", times: ["20:00"], timeDraft: "8:00",
      drugs: [drugRow(" Амлодипин ", " 5 мг "), drugRow("Аспирин", ""), drugRow("", "")], days: [5, 1],
    };
    expect(toBody(form)).toEqual({
      kind: "medication", title: "Утренние таблетки", dose_note: null,
      drugs: [{ name: "Амлодипин", dose: "5 мг" }, { name: "Аспирин", dose: null }],
      times: ["08:00", "20:00"], days_of_week: [1, 5], requires_confirmation: true, escalate_after_min: 30, active: true,
    });
  });

  it("не лекарство — без препаратов; без подтверждения — минуты по умолчанию", () => {
    const form = { ...withKind({ ...emptyForm(), drugs: [drugRow("Амлодипин")] }, "water"), title: "Вода", times: ["10:00"], escalateAfter: "" };
    expect(toBody(form)).toMatchObject({ kind: "water", drugs: [], requires_confirmation: false, escalate_after_min: 30 });
  });

  it("изменение: форма из сохранённого напоминания даёт то же тело", () => {
    const form = fromReminder(REMINDER);
    expect(form.confirmationTouched).toBe(true);
    expect(toBody(form)).toEqual({
      kind: "medication", title: "Утренние таблетки", dose_note: "1 белая", drugs: [{ name: "Амлодипин", dose: "5 мг" }],
      times: ["08:00", "20:00"], days_of_week: [1, 3, 5], requires_confirmation: false, escalate_after_min: 45, active: true,
    });
  });
});
