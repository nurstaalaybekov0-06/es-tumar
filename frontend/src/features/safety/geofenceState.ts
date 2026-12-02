/** Последний ответ сервера о геозоне — для баннера «Вы далеко от дома» (ТЗ 8.9.2). */
import { useSyncExternalStore } from "react";

import type { Schemas } from "@/api/client";

export type GeofenceState = Schemas["HeartbeatOut"]["geofence_state"];

/** Без свежих точек баннер не висит вечно: геолокацию могли выключить. */
export const GEOFENCE_FRESH_MS = 10 * 60_000;

let current: { state: GeofenceState; at: number } | null = null;
const listeners = new Set<() => void>();

export function setGeofenceState(state: GeofenceState | null, at = Date.now()) {
  current = state === null ? null : { state, at };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => current;

/** «Снаружи», если последний ответ сервера был таким и не старше 10 минут. */
export function isAway(value: typeof current, now: number): boolean {
  return value !== null && value.state === "outside" && now - value.at <= GEOFENCE_FRESH_MS;
}

export function useAwayFromHome(now: number): boolean {
  return isAway(useSyncExternalStore(subscribe, snapshot, () => null), now);
}
