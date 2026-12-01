import { useCallback, useLayoutEffect, useRef } from "react";

/** Секундомер шага проверки: фиксирует время первого показа задания. */
export function useStopwatch() {
  const started = useRef<{ tick: number; date: Date } | null>(null);
  useLayoutEffect(() => {
    started.current ??= { tick: performance.now(), date: new Date() };
  }, []);
  const now = useCallback(() => performance.now(), []);
  const elapsed = useCallback(() => Math.round(performance.now() - (started.current?.tick ?? performance.now())), []);
  const startDate = useCallback(() => started.current?.date ?? new Date(), []);
  return { now, elapsed, startDate };
}
