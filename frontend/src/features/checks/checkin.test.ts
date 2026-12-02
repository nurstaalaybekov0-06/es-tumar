import { describe, expect, it } from "vitest";

import { checkinCardVisible, minutesOf, type CheckinCardInput } from "./checkin";
import { checkinConfig } from "./checkinConfig";

const ZONE = "Asia/Bishkek"; // UTC+6
/** Местное время Бишкека `HH:MM` 30 ноября 2026 → момент. */
const at = (time: string, day = 30) => new Date(`2026-11-${day}T${time}:00+06:00`);

function visible(time: string, over: Partial<CheckinCardInput> = {}) {
  return checkinCardVisible({ now: at(time), zone: ZONE, enabled: true, deadline: "11:00:00", checkedInToday: false, ...over });
}

describe("утренняя карточка по времени (ТЗ 5.2, 8.19)", () => {
  it("видна с 05:00 до срока, не раньше и не в сам срок", () => {
    expect(checkinConfig).toEqual({ morningStart: "05:00", defaultDeadline: "11:00" });
    expect(visible("04:59")).toBe(false);
    expect(visible("05:00")).toBe(true);
    expect(visible("10:59")).toBe(true);
    expect(visible("11:00")).toBe(false);
    expect(visible("23:30")).toBe(false);
    expect(visible("07:00", { deadline: "08:30" })).toBe(true);
    expect(visible("08:30", { deadline: "08:30" })).toBe(false);
  });

  it("время — в часовом поясе близкого, а не телефона", () => {
    const now = new Date("2026-11-30T00:30:00Z"); // 06:30 в Бишкеке, 01:30 в Лондоне
    expect(checkinCardVisible({ now, zone: ZONE, enabled: true, deadline: "11:00", checkedInToday: false })).toBe(true);
    expect(checkinCardVisible({ now, zone: "Europe/London", enabled: true, deadline: "11:00", checkedInToday: false })).toBe(false);
  });

  it("выключена семьёй или уже отметился — карточки нет", () => {
    expect(visible("08:00", { enabled: false })).toBe(false);
    expect(visible("08:00", { checkedInToday: true, profileAt: at("07:50") })).toBe(false);
    expect(visible("08:00", { tappedOn: "2026-11-30" })).toBe(false);
    expect(visible("08:00", { tappedOn: "2026-11-29" })).toBe(true); // вчерашнее нажатие не считается
  });

  it("профиль загружен до 05:00 — его «отметился» относится ко вчерашнему утру", () => {
    expect(visible("05:10", { checkedInToday: true, profileAt: at("04:40") })).toBe(true);
    expect(visible("05:10", { checkedInToday: true, profileAt: at("20:00", 29) })).toBe(true);
    expect(visible("05:10", { checkedInToday: true, profileAt: at("05:05") })).toBe(false);
  });

  it("срок в формате API и неразборчивое время", () => {
    expect(minutesOf("11:00:00")).toBe(660);
    expect(minutesOf("09:30")).toBe(570);
    expect(minutesOf("24:00")).toBeNull();
    expect(minutesOf("9:30")).toBeNull();
    expect(visible("08:00", { deadline: "soon" })).toBe(false);
  });
});
