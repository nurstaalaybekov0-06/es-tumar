/** Состояние тревоги падения и демо-симуляция (ТЗ 8.9.3). */
import { useSyncExternalStore } from "react";

import { createFallDetector, type FallEvent } from "./fallDetector";
import { demoFallTrace } from "./fallTraces";

let active: FallEvent | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Новая тревога не перебивает уже открытую. */
export function raiseFallAlarm(event: FallEvent): boolean {
  if (active) return false;
  active = event;
  emit();
  return true;
}

export function clearFallAlarm() {
  active = null;
  emit();
}

export function useFallAlarm(): FallEvent | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => active,
    () => null,
  );
}

/** «Симулировать падение» (демо-панель): записанный след через тот же детектор, что и у датчика. */
export function simulateFall(now = performance.now()): boolean {
  const detector = createFallDetector();
  for (const sample of demoFallTrace(now)) {
    const event = detector.push(sample);
    if (event) return raiseFallAlarm(event);
  }
  return false;
}
