import { afterEach, describe, expect, it } from "vitest";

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

  it("формы по роду через контекст i18next (ТЗ 11.1)", async () => {
    await setLanguage("ru");
    expect(i18n.t("reminders.confirm.medication", { context: "female" })).toBe("Выпила");
    expect(i18n.t("reminders.confirm.medication", { context: "male" })).toBe("Выпил");
    expect(i18n.t("reminders.confirm.medication")).toBe("Выпил(а)");
    await setLanguage("ky");
    expect(i18n.t("reminders.confirm.medication", { context: "female" })).toBe("Ичтим");
  });

  it("выбор языка запоминается, без выбора — язык браузера", async () => {
    expect(initialLanguage(["ky-KG", "ru"])).toBe("ky");
    expect(initialLanguage(["en-US"])).toBe("ru");
    await setLanguage("ky");
    expect(initialLanguage(["en-US"])).toBe("ky");
  });
});
