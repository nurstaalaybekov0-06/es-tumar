import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = readFileSync(resolve(import.meta.dirname, "../../index.css"), "utf8");

function luminance(token: string): number {
  const hex = styles.match(new RegExp(`--color-${token}: #([0-9a-f]{6});`))?.[1];
  if (!hex) throw new Error(`Missing color token: ${token}`);
  const channels = [0, 2, 4].map((index) => {
    const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

describe("контраст главного экрана пожилого (ТЗ 5.1)", () => {
  it.each([
    ["ink", "paper"],
    ["ink", "sage"],
    ["ink", "apricot-soft"],
    ["on-primary", "primary"],
    ["on-primary", "primary-hover"],
    ["on-danger", "danger-hover"],
    ["primary", "sage"],
  ])("%s и %s дают ≥ 7:1", (text, background) => {
    const a = luminance(text);
    const b = luminance(background);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(7);
  });

  it("сохраняет заданный красный цвет SOS", () => {
    expect(styles).toMatch(/--color-danger: #b71c1c;/i);
  });
});
