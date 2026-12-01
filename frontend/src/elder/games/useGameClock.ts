import { useLayoutEffect, useRef } from "react";

import type { DailyGame, GameResult, Metrics } from "./types";

/** Фиксирует время появления поля и выдаёт результат один раз, сразу после завершения. */
export function useGameClock<G extends DailyGame>(
  finishTick: number | null,
  metrics: (startTick: number) => Metrics[G],
  onFinish: (result: GameResult<G>) => void,
) {
  const start = useRef<{ tick: number; date: number } | null>(null);
  const reported = useRef(false);

  useLayoutEffect(() => {
    start.current ??= { tick: performance.now(), date: Date.now() };
  }, []);

  useLayoutEffect(() => {
    if (finishTick == null || !start.current || reported.current) return;
    const { tick, date } = start.current;
    reported.current = true;
    onFinish({
      metrics: metrics(tick),
      startedAt: new Date(date),
      finishedAt: new Date(date + Math.round(finishTick - tick)),
    });
  }, [finishTick, metrics, onFinish]);
}
