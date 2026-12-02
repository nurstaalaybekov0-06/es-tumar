import { describe, expect, it } from "vitest";

import type { ReminderEvent } from "./api";
import { calendarWeeks, countByStatus, dayKey, groupByDay, isoWeekday, lastDays } from "./history";

function event(id: string, scheduled_for: string, status: ReminderEvent["status"] = "confirmed"): ReminderEvent {
  return {
    id, reminder_id: "m1", kind: "medication", title: "Таблетки", scheduled_for, status, notified_at: null, snoozed_until: null,
    confirmed_at: null, confirmed_by: null, escalated_at: null, late: false,
  };
}

describe("история за 14 дней в поясе близкого", () => {
  it("местная дата — по поясу близкого, а не браузера", () => {
    // 19:30 UTC 1 декабря — уже 2 декабря в Бишкеке (UTC+6).
    expect(dayKey(new Date("2026-12-01T19:30:00Z"), "Asia/Bishkek")).toBe("2026-12-02");
    expect(dayKey(new Date("2026-12-01T19:30:00Z"), "Europe/Moscow")).toBe("2026-12-01");
  });

  it("14 дней по сегодня включительно, через границу месяца", () => {
    const days = lastDays("2026-12-02", 14);
    expect(days).toHaveLength(14);
    expect(days[0]).toBe("2026-11-19");
    expect(days.at(-1)).toBe("2026-12-02");
  });

  it("календарь начинается с понедельника, пустые клетки — null", () => {
    expect(isoWeekday("2026-11-30")).toBe(1);
    expect(isoWeekday("2026-12-06")).toBe(7);
    const weeks = calendarWeeks(lastDays("2026-12-02", 14)); // 19.11 — четверг
    expect(weeks).toHaveLength(3);
    expect(weeks[0]).toEqual([null, null, null, "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"]);
    expect(weeks[2]).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", null, null, null, null]);
    expect(calendarWeeks([])).toEqual([]);
  });

  it("события раскладываются по местным дням и сортируются по времени", () => {
    const byDay = groupByDay(
      [event("b", "2026-12-02T14:00:00Z"), event("a", "2026-12-01T20:00:00Z"), event("c", "2026-12-01T17:00:00Z", "missed")],
      "Asia/Bishkek",
    );
    expect(byDay.get("2026-12-02")?.map((e) => e.id)).toEqual(["a", "b"]);
    expect(byDay.get("2026-12-01")?.map((e) => e.id)).toEqual(["c"]);
  });

  it("порядок событий не зависит от смещения в ISO-строке", () => {
    const events = [
      event("later", "2026-12-02T02:30:00Z"),
      event("earlier", "2026-12-02T08:00:00+06:00"),
    ];
    expect(groupByDay(events, "Asia/Bishkek").get("2026-12-02")?.map((e) => e.id)).toEqual(["earlier", "later"]);
  });

  it("сводка дня по статусам", () => {
    expect(countByStatus([event("a", "x"), event("b", "x", "missed"), event("c", "x")])).toEqual([["confirmed", 2], ["missed", 1]]);
  });
});
