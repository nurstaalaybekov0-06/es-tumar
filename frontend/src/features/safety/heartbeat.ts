/** Отправка геопозиции, пока приложение открыто (ТЗ 8.9.2). Логика без React — чтобы покрыть тестами. */
import type { Schemas } from "@/api/client";

export const HEARTBEAT_INTERVAL_MS = 60_000; // точка раз в 60 с…
export const MOVE_THRESHOLD_M = 50; // …или сразу при сдвиге больше 50 м
export const FIX_MAX_AGE_MS = 5 * 60_000; // старую точку не выдаём за текущую (сервер ставит ей время приёма)
export const TICK_MS = 15_000; // проверка таймера и разрешения
export const WATCH_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 };
const EARTH_RADIUS_M = 6_371_000;

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number | null;
  /** Когда точка получена (мс). */
  at: number;
}

export interface Sent {
  fix: Fix;
  at: number;
}

export function distanceM(a: Pick<Fix, "lat" | "lng">, b: Pick<Fix, "lat" | "lng">): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Какую точку отправить сейчас: первую, при сдвиге > 50 м или через 60 с после прошлой; иначе `null`. */
export function nextHeartbeat(sent: Sent | null, fix: Fix | null, now: number): Fix | null {
  if (!fix || now - fix.at > FIX_MAX_AGE_MS) return null;
  if (!sent) return fix;
  if (distanceM(sent.fix, fix) > MOVE_THRESHOLD_M) return fix;
  return now - sent.at >= HEARTBEAT_INTERVAL_MS ? fix : null;
}

export function fixFrom(position: GeolocationPosition, now: number): Fix {
  const { latitude, longitude, accuracy } = position.coords;
  return { lat: latitude, lng: longitude, accuracy: Number.isFinite(accuracy) ? accuracy : null, at: now };
}

export interface HeartbeatDeps {
  geolocation: Pick<Geolocation, "watchPosition" | "clearWatch"> | undefined;
  /** Разрешение уже дано — следить без неожиданного запроса разрешения. */
  permitted: () => Promise<boolean>;
  sendPoint: (body: Schemas["HeartbeatIn"]) => Promise<void>;
  /** Отметка «был в приложении» без координат — при возврате на вкладку. */
  sendPresence: () => void;
  now: () => number;
}

/** Запускает слежение; возвращает функцию остановки. */
export function startLocationHeartbeat(deps: HeartbeatDeps): () => void {
  let latest: Fix | null = null;
  let sent: Sent | null = null;
  let watchId: number | null = null;
  let checking = false;
  let sending = false;
  let stopped = false;

  function trySend() {
    if (sending || stopped) return;
    const now = deps.now();
    const fix = nextHeartbeat(sent, latest, now);
    if (!fix) return;
    // Неудачная отправка не повторяется сразу: следующая точка — через 60 с или при сдвиге.
    sent = { fix, at: now };
    sending = true;
    const body = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, client_ts: new Date(now).toISOString() };
    void deps.sendPoint(body).catch(() => undefined).finally(() => { sending = false; });
  }

  async function watch() {
    if (watchId !== null || checking || stopped || !deps.geolocation) return;
    checking = true;
    try {
      if (!(await deps.permitted().catch(() => false)) || stopped) return;
      watchId = deps.geolocation.watchPosition(
        (position) => {
          latest = fixFrom(position, deps.now());
          trySend();
        },
        () => undefined, // нет сигнала — ждём следующей точки
        WATCH_OPTIONS,
      );
    } finally {
      checking = false;
    }
  }

  function tick() {
    void watch();
    trySend();
  }

  function onVisibility() {
    if (document.hidden) return;
    deps.sendPresence();
    tick();
  }

  document.addEventListener("visibilitychange", onVisibility);
  const timer = window.setInterval(tick, TICK_MS);
  void watch();
  return () => {
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    if (watchId !== null) deps.geolocation?.clearWatch(watchId);
  };
}

/** Одна точка для SOS: высокая точность, таймаут 10 с; без геолокации — `null` (ТЗ 8.9.1). */
export function locateOnce(
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined,
  now: () => number = Date.now,
  timeoutMs = 10_000,
): Promise<Fix | null> {
  if (!geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    // Некоторые браузеры не считают таймаут, пока висит запрос разрешения.
    const guard = window.setTimeout(() => resolve(null), timeoutMs + 1_000);
    const done = (fix: Fix | null) => {
      window.clearTimeout(guard);
      resolve(fix);
    };
    try {
      geolocation.getCurrentPosition(
        (position) => done(fixFrom(position, now())),
        () => done(null),
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
      );
    } catch {
      done(null);
    }
  });
}
