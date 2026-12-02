import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { deviceMeKey } from "@/elder/useDeviceMe";
import { i18n } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { FallAlarm, type FallAlarmDeps } from "./FallAlarm";
import { clearFallAlarm, raiseFallAlarm, simulateFall } from "./fallAlarmStore";
import { FALL_CONFIG } from "./fallConfig";
import { startFallDetection, type FallDetectionDeps, type FallSensor } from "./motionSensor";
import type { FallEvent } from "./fallDetector";
import { demoFallTrace } from "./fallTraces";

const ME: Schemas["DeviceMe"] = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: "Бишкек, ул. Токтогула, 1", home_lat: null, home_lng: null, support_level: "independent",
  wears_glasses: false, hearing_aid: false, show_results_to_elder: false, checkin_enabled: false,
  checkin_deadline: "11:00:00", checked_in_today: false, fall_detection_enabled: true, consent_given: true,
  test_due: false, practiced_today: true, screenings_done: 0, messages: [],
  relatives: [{
    id: "n1", name: "Нурлан", relation: "son", phone: "+996555000001", is_emergency: true,
    note: null, avatar_url: null, voice_url: null,
  }],
};

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("ru");
});

afterEach(() => {
  cleanup();
  clearFallAlarm();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

class FakeWindow {
  private handlers = new Map<string, Set<(event: Event) => void>>();
  private timers: (() => void)[] = [];
  addEventListener(type: string, handler: (event: Event) => void) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(handler);
  }
  removeEventListener(type: string, handler: (event: Event) => void) {
    this.handlers.get(type)?.delete(handler);
  }
  setTimeout(handler: () => void) {
    this.timers.push(handler);
    return this.timers.length;
  }
  clearTimeout(id: number) {
    this.timers[id - 1] = () => undefined;
  }
  fire(type: string, event: object) {
    for (const handler of [...(this.handlers.get(type) ?? [])]) handler(event as Event);
  }
  runTimers() {
    for (const timer of this.timers) timer();
  }
  count(type: string) {
    return this.handlers.get(type)?.size ?? 0;
  }
}

function detection(over: Partial<FallDetectionDeps> = {}) {
  const target = new FakeWindow();
  const sensor: FallSensor[] = [];
  const falls: FallEvent[] = [];
  const stop = startFallDetection({
    target: target as unknown as FallDetectionDeps["target"],
    motion: {},
    wasGranted: () => false,
    onFall: (event) => falls.push(event),
    onSensor: (status) => sensor.push(status),
    ...over,
  });
  return { target, sensor, falls, stop };
}

const motion = (t: number, x: number | null, y: number | null, z: number | null) => ({
  timeStamp: t,
  accelerationIncludingGravity: { x, y, z },
});

describe("датчик движения телефона (ТЗ 8.9.3)", () => {
  it("нет DeviceMotionEvent — семья видит «недоступен»", () => {
    expect(detection({ motion: undefined }).sensor).toEqual(["unavailable"]);
  });

  it("след падения с датчика → тревога; первая точка → «доступен», один раз", () => {
    const { target, sensor, falls, stop } = detection();
    for (const s of demoFallTrace()) target.fire("devicemotion", motion(s.t, s.ax, s.ay, s.az));
    target.runTimers();
    expect(sensor).toEqual(["available"]);
    expect(falls).toHaveLength(1);
    stop();
    expect(target.count("devicemotion")).toBe(0);
  });

  it("данных нет 3 с: iPhone без разрешения — «нет разрешения», иначе «недоступен»", () => {
    const ios = detection({ motion: { requestPermission: async () => "granted" } });
    ios.target.fire("devicemotion", motion(0, null, null, null)); // пустые точки не в счёт
    ios.target.runTimers();
    expect(ios.sensor).toEqual(["no_permission"]);
    const other = detection();
    other.target.runTimers();
    expect(other.sensor).toEqual(["unavailable"]);
  });

  it("iPhone: разрешение уже давали — обновляем молча первым касанием, иначе не спрашиваем", () => {
    const requestPermission = vi.fn(async () => "granted" as const);
    const granted = detection({ motion: { requestPermission }, wasGranted: () => true });
    granted.target.fire("click", {});
    granted.target.fire("click", {});
    expect(requestPermission).toHaveBeenCalledTimes(1);
    const fresh = detection({ motion: { requestPermission } });
    expect(fresh.target.count("click")).toBe(0);
  });
});

function openAlarm(over: Partial<FallAlarmDeps> = {}) {
  localStorage.setItem(DEVICE_TOKEN_KEY, "token-1");
  const client = new QueryClient();
  client.setQueryData(deviceMeKey(deviceToken.session().version), ME);
  const posted: Schemas["FallIn"][] = [];
  const stopSignal = vi.fn();
  const deps: FallAlarmDeps = {
    now: () => new Date("2026-12-02T08:00:00Z"),
    online: () => true,
    locate: async () => ({ lat: 42.87, lng: 74.56, accuracy: 20, at: 0 }),
    post: async (body) => { posted.push(body); return "sent"; },
    signal: vi.fn(() => stopSignal),
    ...over,
  };
  render(<QueryClientProvider client={client}><FallAlarm deps={deps} /></QueryClientProvider>);
  return { posted, deps, stopSignal };
}

const EVENT: FallEvent = { at: 1_000, peakG: 3.456 };

describe("оверлей «Вы упали?» (ТЗ 8.9.3)", () => {
  it("без тревоги — ничего; тревога — вопрос, сигнал, отсчёт", () => {
    const { deps } = openAlarm();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => { raiseFallAlarm(EVENT); });
    expect(screen.getByRole("alertdialog", { name: "Вы упали? С вами всё в порядке?" })).toBeTruthy();
    expect(deps.signal).toHaveBeenCalledWith("Вы упали? С вами всё в порядке?", "ru");
    expect(screen.getByRole("timer").textContent).toContain(String(FALL_CONFIG.alarmSeconds));
  });

  it("«Я в порядке» — confirmed_ok без координат, сигнал выключен, оверлей закрыт", async () => {
    const { posted, stopSignal } = openAlarm();
    act(() => { raiseFallAlarm(EVENT); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Я в порядке" })); });
    expect(posted).toEqual([{ response: "confirmed_ok", peak_g: 3.46, client_ts: "2026-12-02T08:00:00.000Z" }]);
    expect(stopSignal).toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("«Нужна помощь» — needs_help с точкой, потом статус и кнопки звонка", async () => {
    const { posted } = openAlarm();
    act(() => { raiseFallAlarm(EVENT); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Нужна помощь" })); });
    expect(posted).toEqual([{
      response: "needs_help", peak_g: 3.46, client_ts: "2026-12-02T08:00:00.000Z", lat: 42.87, lng: 74.56, accuracy: 20,
    }]);
    expect(screen.getByRole("status").textContent).toBe("Родные получили сообщение. Оставайтесь на месте");
    expect(screen.getByRole("link", { name: /Позвонить: Нурлан/ }).getAttribute("href")).toBe("tel:+996555000001");
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("нет ответа 30 с — no_response, один раз; без сети — «позвоните родным»", async () => {
    vi.useFakeTimers();
    const { posted, stopSignal } = openAlarm({ online: () => false, post: async (body) => { posted.push(body); return "queued"; } });
    act(() => { raiseFallAlarm(EVENT); });
    await act(async () => { await vi.advanceTimersByTimeAsync((FALL_CONFIG.alarmSeconds - 1) * 1_000); });
    expect(posted).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(posted.map((p) => p.response)).toEqual(["no_response"]);
    expect(stopSignal).toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Нет интернета — позвоните родным");
  });

  it("вторая тревога не перебивает открытую", () => {
    openAlarm();
    expect(raiseFallAlarm(EVENT)).toBe(true);
    expect(raiseFallAlarm({ at: 2_000, peakG: 5 })).toBe(false);
  });
});

describe("демо: «Симулировать падение» (ТЗ 8.9.3, 18)", () => {
  it("прогоняет след через детектор и поднимает тревогу", () => {
    openAlarm();
    act(() => { expect(simulateFall()).toBe(true); });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});
