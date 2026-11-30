import { describe, expect, it } from "vitest";

import { i18n } from "./index";
import ky from "./ky.json";
import ru from "./ru.json";

type Tree = { [key: string]: string | Tree };
const { _review, ...kyTranslations } = ky;

/** Проверяем и строки, и структуру разделов, включая пустые. */
function keyShape(tree: Tree): Tree {
  return Object.fromEntries(Object.entries(tree).map(([key, value]) => [
    key,
    typeof value === "string" ? "" : keyShape(value),
  ]));
}

function translationEntries(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === "string" ? [[path, value]] : translationEntries(value, path);
  });
}

describe("i18n: ru.json и ky.json", () => {
  it("наборы ключей совпадают (ТЗ 11.1)", () => {
    expect(keyShape(kyTranslations)).toEqual(keyShape(ru));
  });

  it("кыргызские тексты помечены как черновики", () => {
    expect(_review).toBe("native speaker check needed");
    expect(i18n.hasResourceBundle("ky", "_review")).toBe(false);
  });

  it("нет пустых строк", () => {
    for (const [name, tree] of [["ru", ru], ["ky", kyTranslations]] as const) {
      const empty = translationEntries(tree).filter(([, value]) => !value.trim()).map(([path]) => path);
      expect(empty, name).toEqual([]);
    }
  });

  it("i18next загружает все неймспейсы из ТЗ 11.1", () => {
    for (const ns of ["common", "elder", "family", "clock", "games", "speech", "reminders", "safety", "faces", "report"]) {
      expect(i18n.hasResourceBundle("ru", ns), ns).toBe(true);
      expect(i18n.hasResourceBundle("ky", ns), ns).toBe(true);
    }
  });

  it("сравнение замечает лишние ключи, пропуски и разный тип узла", () => {
    const { yes: _yes, ...commonWithoutYes } = kyTranslations.common;
    expect(keyShape({ ...kyTranslations, extra: { only: "ky" } })).not.toEqual(keyShape(ru));
    expect(keyShape({ ...kyTranslations, common: commonWithoutYes })).not.toEqual(keyShape(ru));
    expect(keyShape({ ...kyTranslations, common: "" })).not.toEqual(keyShape(ru));
    expect(keyShape({ ...kyTranslations, _extra: {} })).not.toEqual(keyShape(ru));
  });
});
