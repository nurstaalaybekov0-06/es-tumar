import { useEffect } from "react";

import { api } from "@/api/client";
import { deviceToken } from "@/lib/deviceToken";

import { raiseFallAlarm } from "./fallAlarmStore";
import { MOTION_GRANTED_KEY, startFallDetection, type FallSensor, type MotionApi } from "./motionSensor";

function motionGranted(): boolean {
  try {
    return localStorage.getItem(MOTION_GRANTED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Семья видит в настройках, работает ли датчик на этом телефоне (ТЗ 8.9.3). Не дошло — скажем в следующий раз. */
async function reportSensor(status: FallSensor) {
  const token = deviceToken.read();
  if (!token) return;
  try {
    await api.POST("/api/device/heartbeat", {
      headers: { "X-Device-Token": token },
      body: { client_ts: new Date().toISOString(), fall_sensor: status },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // нет сети
  }
}

/** `useFallDetection` (ТЗ 8.9.3): пока открыто приложение и семья включила функцию. */
export function useFallDetection() {
  useEffect(() => startFallDetection({
    target: window,
    motion: typeof DeviceMotionEvent === "undefined" ? undefined : (DeviceMotionEvent as MotionApi),
    wasGranted: motionGranted,
    onFall: (event) => { raiseFallAlarm(event); },
    onSensor: (status) => { void reportSensor(status); },
  }), []);
}
