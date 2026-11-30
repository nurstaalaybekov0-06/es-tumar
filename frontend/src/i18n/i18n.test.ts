import { afterEach, describe, expect, it, vi } from "vitest";

import { i18n, initialLanguage, setLanguage } from "./index";

afterEach(async () => {
  await setLanguage("ru");
  localStorage.clear();
});

describe("i18n", () => {
  it("смена языка меняет тексты и <html lang> (ТЗ 13)", async () => {
    await setLanguage("ky");
    expect(document.documentElement.lang).toBe("ky");
    expect(i18n.t("elder.help")).toBe("Жардам");
    await setLanguage("ru");
    expect(document.documentElement.lang).toBe("ru");
    expect(i18n.t("elder.help")).toBe("Помощь");
  });

  it.each([
    ["reminders.confirm.medication", "Выпил(а)", "Выпила", "Выпил", "Ичтим"],
    ["reminders.confirm.water", "Выпил(а)", "Выпила", "Выпил", "Ичтим"],
    ["reminders.confirm.meal", "Покушал(а)", "Покушала", "Покушал", "Тамактандым"],
    ["reminders.confirm.gas", "Проверил(а)", "Проверила", "Проверил", "Текшердим"],
    ["safety.lost", "Я потерялся(ась)", "Я потерялась", "Я потерялся", "Адашып калдым"],
    ["wellbeing.putOn", "Надел(а)", "Надела", "Надел", "Тактым"],
  ])("формы %s по роду через контекст i18next (ТЗ 11.1)", async (key, neutral, female, male, kyrgyz) => {
    await setLanguage("ru");
    expect(i18n.t(key)).toBe(neutral);
    expect(i18n.t(key, { context: "female" })).toBe(female);
    expect(i18n.t(key, { context: "male" })).toBe(male);
    await setLanguage("ky");
    expect(i18n.t(key)).toBe(kyrgyz);
    expect(i18n.t(key, { context: "female" })).toBe(kyrgyz);
    expect(i18n.t(key, { context: "male" })).toBe(kyrgyz);
  });

  it("поддерживает локальные ключи и интерполирует значения в неймспейсе", () => {
    expect(i18n.getFixedT("ky", "elder")("greeting", { name: "Айгүл" })).toBe("Саламатсызбы, Айгүл!");
    expect(i18n.getFixedT("ru", "reminders")("confirm.water", { context: "female" })).toBe("Выпила");
  });

  it("выбор языка запоминается, без выбора — язык браузера", async () => {
    expect(initialLanguage(["ky-KG", "ru"])).toBe("ky");
    expect(initialLanguage(["ru-RU", "ky-KG"])).toBe("ru");
    expect(initialLanguage(["kyinvalid", "ru"])).toBe("ru");
    expect(initialLanguage(["en-US"])).toBe("ru");
    localStorage.setItem("es.lang", "unsupported");
    expect(initialLanguage(["en-US", "KY-kg"])).toBe("ky");
    await setLanguage("ky");
    expect(initialLanguage(["en-US"])).toBe("ky");
  });

  it("недоступное хранилище не мешает определению и смене языка", async () => {
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error(); });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(); });
    try {
      expect(initialLanguage(["ky-KG"])).toBe("ky");
      await setLanguage("ky");
      expect(document.documentElement.lang).toBe("ky");
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });
});
