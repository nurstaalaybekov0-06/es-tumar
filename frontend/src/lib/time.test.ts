import { describe, expect, it } from "vitest";

import { formatAgo } from "./time";

const NOW = new Date("2026-11-30T12:00:00Z");

describe("formatAgo", () => {
  it("минуты, часы, дни на русском", () => {
    expect(formatAgo(new Date("2026-11-30T11:59:30Z"), "ru", NOW)).toBe("в эту минуту");
    expect(formatAgo(new Date("2026-11-30T11:48:00Z"), "ru", NOW)).toBe("12 минут назад");
    expect(formatAgo(new Date("2026-11-30T09:00:00Z"), "ru", NOW)).toBe("3 часа назад");
    expect(formatAgo(new Date("2026-11-28T12:00:00Z"), "ru", NOW)).toBe("позавчера");
  });

  it("кыргызский — через Intl, не пустая строка", () => {
    expect(formatAgo(new Date("2026-11-30T11:48:00Z"), "ky", NOW)).toMatch(/12/);
  });
});
