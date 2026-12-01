import { useCallback, useEffect, useRef } from "react";

/** Время игры: отсчёт с момента показа (после монтирования), без нечистых вызовов при рендере. */
export function useGameClock() {
  const started = useRef<number | null>(null);
  const startedAt = useRef<Date | null>(null);
  useEffect(() => {
    started.current = performance.now();
    startedAt.current = new Date();
  }, []);
  const now = useCallback(() => performance.now(), []);
  const elapsed = useCallback(() => performance.now() - (started.current ?? performance.now()), []);
  const shownAt = useCallback(() => started.current ?? performance.now(), []);
  const startDate = useCallback(() => startedAt.current ?? new Date(), []);
  return { now, elapsed, shownAt, startDate };
}
