import { describe, expect, it, vi } from "vitest";

import { localClock, localDate, localIsoDate, partOfDay, safeTimeZone } from "./time";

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
    expect(localDate(now, "Asia/Bishkek", "ky")).toBe("1-декабрь, шейшемби");
  });

  it("при отсутствии кыргызской локали показывает ту же местную дату по-русски", () => {
    const DateTimeFormat = Intl.DateTimeFormat;
    const mock = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
      const requested = Array.isArray(locales) ? locales : [locales];
      const supported = requested.filter((locale) => locale === "ru-RU" || locale === "en-GB");
      return new DateTimeFormat(supported.length > 0 ? supported : "en-US", options);
    });
    try {
      expect(localDate(now, "Asia/Bishkek", "ky")).toBe("вторник, 1 декабря");
    } finally {
      mock.mockRestore();
    }
  });

  it("при неизвестном часовом поясе использует Бишкек", () => {
    expect(safeTimeZone("Europe/Moscow")).toBe("Europe/Moscow");
    expect(safeTimeZone("Invalid/Zone")).toBe("Asia/Bishkek");
    expect(safeTimeZone(undefined)).toBe("Asia/Bishkek");
  });
});

describe("localIsoDate", () => {
  it("дата по часовому поясу подопечного, а не телефона", () => {
    const moment = new Date("2026-11-30T19:30:00Z"); // в Бишкеке уже 1 декабря, 01:30
    expect(localIsoDate(moment, "Asia/Bishkek")).toBe("2026-12-01");
    expect(localIsoDate(moment, "UTC")).toBe("2026-11-30");
  });
});
