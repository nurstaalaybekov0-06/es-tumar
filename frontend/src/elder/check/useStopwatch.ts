import { useCallback, useEffect, useRef } from "react";

/** Секундомер шага проверки: отсчёт с момента показа (после монтирования), без нечистых вызовов при рендере. */
export function useStopwatch() {
  const started = useRef<number | null>(null);
  useEffect(() => {
    started.current = performance.now();
  }, []);
  const now = useCallback(() => performance.now(), []);
  const elapsed = useCallback(() => Math.round(performance.now() - (started.current ?? performance.now())), []);
  return { now, elapsed };
}
