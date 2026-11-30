import { describe, expect, it } from "vitest";

import ky from "./ky.json";
import ru from "./ru.json";

type Tree = { [key: string]: string | Tree };

/** Плоский список ключей вида `elder.tile.call`; служебные ключи-маркеры (`_review`) не считаются. */
export function flattenKeys(tree: Tree, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]) => {
    if (key.startsWith("_")) return [];
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === "string" ? [path] : flattenKeys(value, path);
  });
}

describe("i18n: ru.json и ky.json", () => {
  it("наборы ключей совпадают (ТЗ 11.1)", () => {
    const ruKeys = new Set(flattenKeys(ru as Tree));
    const kyKeys = new Set(flattenKeys(ky as Tree));
    expect([...ruKeys].filter((k) => !kyKeys.has(k))).toEqual([]);
    expect([...kyKeys].filter((k) => !ruKeys.has(k))).toEqual([]);
  });

  it("кыргызские тексты помечены как черновики", () => {
    expect((ky as Tree)._review).toBe("native speaker check needed");
  });

  it("нет пустых строк", () => {
    for (const [name, tree] of [["ru", ru], ["ky", ky]] as const) {
      const empty = flattenKeys(tree as Tree).filter((path) => {
        const value = path.split(".").reduce<string | Tree>((node, part) => (node as Tree)[part] as Tree, tree as Tree);
        return typeof value !== "string" || value.trim() === "";
      });
      expect(empty, name).toEqual([]);
    }
  });

  it("есть все неймспейсы из ТЗ 11.1", () => {
    for (const ns of ["common", "elder", "family", "clock", "games", "speech", "reminders", "safety", "faces", "report"]) {
      expect(ru).toHaveProperty(ns);
      expect(ky).toHaveProperty(ns);
    }
  });

  it("сломанный перевод ловится: лишний ключ даёт расхождение", () => {
    const broken: Tree = { ...(ky as Tree), extra: { only: "ky" } };
    const ruKeys = new Set(flattenKeys(ru as Tree));
    expect(flattenKeys(broken).filter((k) => !ruKeys.has(k))).toEqual(["extra.only"]);
  });
});
