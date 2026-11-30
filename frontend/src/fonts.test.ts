import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function codepointInRanges(cp: number, css: string): boolean {
  const ranges = [...css.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)];
  return ranges.some(([, start, end]) => {
    const lo = parseInt(start ?? "0", 16);
    const hi = end ? parseInt(end, 16) : lo;
    return cp >= lo && cp <= hi;
  });
}

// Оба семейства (Noto Sans — интерфейс, Literata — заголовки) подключаются целиком, со всеми сабсетами.
describe.each(["noto-sans", "literata"])("шрифт %s", (family) => {
  const imports = readFileSync(resolve(root, "src/fonts.ts"), "utf8");
  const weights = [...imports.matchAll(new RegExp(`@fontsource/${family}/(\\d{3})\\.css`, "g"))].map((m) => m[1]);

  it("подключены начертания целиком, со всеми сабсетами (а не один сабсет)", () => {
    expect(weights.length).toBeGreaterThan(0);
    expect(imports).not.toMatch(new RegExp(`${family}/(latin|cyrillic)`));
  });

  it.each(["ң", "ө", "ү", "Ң", "Ө", "Ү"])("буква «%s» покрыта сабсетом cyrillic-ext", (letter) => {
    for (const w of weights) {
      const css = readFileSync(resolve(root, `node_modules/@fontsource/${family}/${w}.css`), "utf8");
      const extBlock = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)]
        .map((m) => m[0])
        .find((block) => /src:[^;]*cyrillic-ext/.test(block));
      expect(extBlock, `${w}.css без cyrillic-ext`).toBeDefined();
      expect(codepointInRanges(letter.codePointAt(0) ?? 0, extBlock ?? "")).toBe(true);
    }
  });
});
