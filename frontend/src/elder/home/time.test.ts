import { describe, expect, it } from "vitest";

import { localClock, localDate, partOfDay } from "./time";

describe("часть суток (ТЗ 8.20): границы", () => {
  it.each([
    [4, "night"],
    [5, "morning"],
    [11, "morning"],
    [12, "day"],
    [16, "day"],
    [17, "evening"],
    [21, "evening"],
    [22, "night"],
    [23, "night"],
    [0, "night"],
  ])("%i:00 → %s", (hour, expected) => {
    expect(partOfDay(hour)).toBe(expected);
  });
});

describe("время и дата в поясе подопечного", () => {
  const now = new Date("2026-11-30T18:59:00Z"); // 00:59 1 декабря в Бишкеке

  it("часы и минуты по Бишкеку", () => {
    expect(localClock(now, "Asia/Bishkek")).toEqual({ hour: 0, minute: 59, text: "00:59" });
  });

  it("дата через Intl: ru-RU и ky-KG", () => {
    expect(localDate(now, "Asia/Bishkek", "ru")).toBe("вторник, 1 декабря");
    expect(localDate(now, "Asia/Bishkek", "ky")).not.toBe("");
  });
});
