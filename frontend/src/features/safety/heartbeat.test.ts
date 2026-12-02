import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  distanceM,
  FIX_MAX_AGE_MS,
  type Fix,
  HEARTBEAT_INTERVAL_MS,
  locateOnce,
  nextHeartbeat,
  startLocationHeartbeat,
  TICK_MS,
  WATCH_OPTIONS,
} from "./heartbeat";

const HOME = { lat: 42.8746, lng: 74.5698 };
const M_PER_DEG = (6_371_000 * Math.PI) / 180;
const north = (m: number, at = 0, accuracy: number | null = 15): Fix => ({ lat: HOME.lat + m / M_PER_DEG, lng: HOME.lng, accuracy, at });

describe("логика отправки heartbeat (ТЗ 8.9.2)", () => {
  it("расстояние по хаверсинусу", () => {
    expect(distanceM(HOME, HOME)).toBe(0);
    expect(distanceM(HOME, north(1000))).toBeCloseTo(1000, 0);
  });

  it("первая точка — сразу; дальше раз в 60 с или при сдвиге > 50 м", () => {
    const first = north(0, 0);
    expect(nextHeartbeat(null, first, 0)).toBe(first);
    const sent = { fix: first, at: 0 };
    expect(nextHeartbeat(sent, north(30, 10_000), 10_000)).toBeNull();
    expect(nextHeartbeat(sent, north(50, 10_000), 10_000)).toBeNull();
    const moved = north(51, 10_000);
    expect(nextHeartbeat(sent, moved, 10_000)).toBe(moved);
    expect(nextHeartbeat(sent, first, HEARTBEAT_INTERVAL_MS - 1)).toBeNull();
    expect(nextHeartbeat(sent, first, HEARTBEAT_INTERVAL_MS)).toBe(first);
  });

  it("нет точки или она устарела — не отправляем", () => {
    expect(nextHeartbeat(null, null, 0)).toBeNull();
    expect(nextHeartbeat(null, north(0, 0), FIX_MAX_AGE_MS)).not.toBeNull();
    expect(nextHeartbeat(null, north(0, 0), FIX_MAX_AGE_MS + 1)).toBeNull();
  });
});

class FakeGeolocation {
  watchers = new Map<number, PositionCallback>();
  options: PositionOptions | undefined;
  private next = 0;
  watchPosition = vi.fn((success: PositionCallback, _error?: PositionErrorCallback | null, options?: PositionOptions) => {
    this.options = options;
    this.watchers.set(++this.next, success);
    return this.next;
  });
  clearWatch = vi.fn((id: number) => { this.watchers.delete(id); });
  emit(fix: Fix) {
    const position = { coords: { latitude: fix.lat, longitude: fix.lng, accuracy: fix.accuracy ?? Number.NaN }, timestamp: Date.now() };
    for (const callback of this.watchers.values()) callback(position as GeolocationPosition);
  }
}

describe("startLocationHeartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T08:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function start(permitted = true) {
    const geolocation = new FakeGeolocation();
    const sendPoint = vi.fn().mockResolvedValue(undefined);
    const sendPresence = vi.fn();
    const allowed = { value: permitted };
    const stop = startLocationHeartbeat({
      geolocation,
      permitted: async () => allowed.value,
      sendPoint,
      sendPresence,
      now: Date.now,
    });
    return { geolocation, sendPoint, sendPresence, stop, allowed };
  }

  it("без разрешения не следит и не спрашивает; после разрешения — начинает на следующей проверке", async () => {
    const env = start(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(env.geolocation.watchPosition).not.toHaveBeenCalled();
    env.allowed.value = true;
    await vi.advanceTimersByTimeAsync(TICK_MS);
    expect(env.geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(env.geolocation.options).toEqual(WATCH_OPTIONS);
    env.stop();
  });

  it("точка сразу, повтор через 60 с даже без движения, сдвиг > 50 м — сразу", async () => {
    const env = start();
    await vi.advanceTimersByTimeAsync(0);
    env.geolocation.emit(north(0));
    expect(env.sendPoint).toHaveBeenCalledTimes(1);
    expect(env.sendPoint.mock.calls[0]![0]).toEqual({
      lat: HOME.lat, lng: HOME.lng, accuracy: 15, client_ts: "2026-12-02T08:00:00.000Z",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    env.geolocation.emit(north(20));
    expect(env.sendPoint).toHaveBeenCalledTimes(1);
    // Телефон лежит: новых точек нет, но таймер шлёт последнюю раз в минуту — сервер подтвердит выход.
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(env.sendPoint).toHaveBeenCalledTimes(2);
    env.geolocation.emit(north(120));
    expect(env.sendPoint).toHaveBeenCalledTimes(3);
    expect(env.sendPoint.mock.calls[2]![0].lat).toBeCloseTo(north(120).lat, 8);
    env.stop();
    expect(env.geolocation.clearWatch).toHaveBeenCalledWith(1);
    await vi.advanceTimersByTimeAsync(5 * HEARTBEAT_INTERVAL_MS);
    expect(env.sendPoint).toHaveBeenCalledTimes(3);
  });

  it("точность неизвестна — уходит null; ошибка отправки не ломает следующие", async () => {
    const env = start();
    env.sendPoint.mockRejectedValueOnce(new TypeError("offline"));
    await vi.advanceTimersByTimeAsync(0);
    env.geolocation.emit(north(0, 0, null));
    expect(env.sendPoint.mock.calls[0]![0].accuracy).toBeNull();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(env.sendPoint).toHaveBeenCalledTimes(2);
    env.stop();
  });

  it("возврат на вкладку — отметка без координат", async () => {
    const env = start();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(env.sendPresence).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(env.sendPresence).toHaveBeenCalledTimes(1);
    env.stop();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(env.sendPresence).toHaveBeenCalledTimes(1);
  });
});

describe("locateOnce для SOS", () => {
  afterEach(() => vi.useRealTimers());

  it("точка с высокой точностью и таймаутом 10 с", async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback, _e?: PositionErrorCallback | null, options?: PositionOptions) => {
      expect(options).toEqual({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
      success({ coords: { latitude: 1, longitude: 2, accuracy: 30 }, timestamp: 0 } as GeolocationPosition);
    });
    expect(await locateOnce({ getCurrentPosition }, () => 5)).toEqual({ lat: 1, lng: 2, accuracy: 30, at: 5 });
  });

  it("ошибка, отказ или зависший запрос разрешения — null", async () => {
    expect(await locateOnce(undefined)).toBeNull();
    expect(await locateOnce({ getCurrentPosition: (_s, error) => error?.({ code: 1 } as GeolocationPositionError) })).toBeNull();
    vi.useFakeTimers();
    const pending = locateOnce({ getCurrentPosition: () => undefined });
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await pending).toBeNull();
  });
});
