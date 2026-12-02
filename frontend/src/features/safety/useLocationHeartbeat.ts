import { useEffect } from "react";

import { api } from "@/api/client";
import { deviceToken } from "@/lib/deviceToken";
import { outbox } from "@/lib/outbox";

import { setGeofenceState } from "./geofenceState";
import { startLocationHeartbeat } from "./heartbeat";

async function geolocationPermitted(): Promise<boolean> {
  if (!navigator.permissions?.query) return true; // старые браузеры: разрешение спросит сам браузер
  try {
    return (await navigator.permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return true;
  }
}

/**
 * `useLocationHeartbeat` (ТЗ 5.2, 8.9.2): пока приложение открыто — точка раз в 60 с или при сдвиге > 50 м,
 * при возврате на вкладку — отметка «был в приложении». Точки с координатами в outbox не копятся:
 * сервер ставит точке время приёма, а старая точка исказила бы геозону.
 */
export function useLocationHeartbeat() {
  useEffect(() => startLocationHeartbeat({
    geolocation: typeof navigator === "undefined" ? undefined : navigator.geolocation,
    permitted: geolocationPermitted,
    now: Date.now,
    sendPresence: () => {
      void outbox().post({ kind: "heartbeat", body: { client_ts: new Date().toISOString() } }).catch(() => undefined);
    },
    sendPoint: async (body) => {
      const token = deviceToken.read();
      if (!token) return;
      const { data } = await api.POST("/api/device/heartbeat", {
        headers: { "X-Device-Token": token },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (data && deviceToken.read() === token) setGeofenceState(data.geofence_state);
    },
  }), []);
}
