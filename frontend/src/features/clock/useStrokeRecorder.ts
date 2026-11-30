import { useCallback, useReducer, useState } from "react";

import { StrokeRecorder, type RecorderOptions } from "./recorder";

/** Рекордер на всё время теста + счётчик версий для перерисовки после undo / clear / смены этапа. */
export function useStrokeRecorder(options: RecorderOptions = {}) {
  const [recorder] = useState(
    () =>
      new StrokeRecorder({
        dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
        ...options,
      }),
  );
  const [version, bump] = useReducer((v: number) => v + 1, 0);
  // Окончание штриха обновляет кнопки и статус, холст уже нарисовал этот штрих.
  const [, refresh] = useReducer((v: number) => v + 1, 0);

  const undo = useCallback(() => {
    if (recorder.undo()) bump();
  }, [recorder]);
  const clear = useCallback(() => {
    if (recorder.clear()) bump();
  }, [recorder]);
  const nextPhase = useCallback(() => {
    const done = recorder.nextPhase();
    bump();
    return done;
  }, [recorder]);

  return { recorder, version, undo, clear, nextPhase, refresh };
}
