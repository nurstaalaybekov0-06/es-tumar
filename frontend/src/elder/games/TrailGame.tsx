import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { BOX, CIRCLES, DIAMETER, initialTrail, LAYOUTS, trailMetrics, trailReducer } from "./trail";
import type { GameProps } from "./types";
import { useGameClock } from "./useGameClock";

const PRACTICE_CIRCLES = 4;

/** «Соедини по порядку»: 12 кругов ⌀ 64 px (область нажатия 80 px), линия за верными тапами, ошибка — вспышка и вибрация (ТЗ 8.4.3). */
export function TrailGame({ practice = false, layoutId, onFinish }: GameProps & { layoutId: number }) {
  const { t } = useTranslation();
  const layout = LAYOUTS[layoutId % LAYOUTS.length]!;
  const count = practice ? PRACTICE_CIRCLES : CIRCLES;
  const points = layout.slice(0, count);
  const [state, dispatch] = useReducer(trailReducer, undefined, initialTrail);
  const [flashOff, setFlashOff] = useState(0); // счётчик ошибок, чья вспышка уже погасла
  const clock = useGameClock();
  const done = state.next > count;

  const flash = state.lastError != null && flashOff < state.errors ? state.lastError : null;
  useEffect(() => {
    if (state.lastError == null || state.errors === 0) return undefined;
    navigator.vibrate?.(120);
    const errors = state.errors;
    const id = window.setTimeout(() => setFlashOff(errors), 400);
    return () => window.clearTimeout(id);
  }, [state.errors, state.lastError]);

  useEffect(() => {
    if (!done) return undefined;
    const id = window.setTimeout(
      () => onFinish({ metrics: trailMetrics(state, clock.shownAt(), layoutId), startedAt: clock.startDate(), finishedAt: new Date() }),
      600,
    );
    return () => window.clearTimeout(id);
  }, [clock, done, layoutId, onFinish, state]);

  const connected = points.slice(0, state.next - 1);
  return (
    <div className="flex flex-col items-center gap-4">
      <p role="status" className="min-h-10 text-center text-elder-lg font-semibold">{done ? t("elder.games.done") : `${Math.min(state.next, count)} / ${count}`}</p>
      <div className="relative w-full max-w-[340px]" style={{ aspectRatio: `${BOX.width} / ${BOX.height}` }}>
        <svg viewBox={`0 0 ${BOX.width} ${BOX.height}`} className="absolute inset-0 size-full" aria-hidden="true">
          {connected.slice(1).map((p, i) => (
            <line key={i} x1={connected[i]!.x} y1={connected[i]!.y} x2={p.x} y2={p.y} stroke="var(--color-primary)" strokeWidth={5} strokeLinecap="round" />
          ))}
        </svg>
        {points.map((p, i) => {
          const n = i + 1;
          const isDone = n < state.next;
          return (
            <button
              key={n}
              type="button"
              aria-label={t("elder.games.circle", { n })}
              disabled={done}
              onClick={() => dispatch({ type: "tap", n, at: clock.now() })}
              className="absolute flex size-game-card -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
              style={{ left: `${(p.x / BOX.width) * 100}%`, top: `${(p.y / BOX.height) * 100}%` }}
            >
              <span
                className={cn(
                  "flex items-center justify-center rounded-full border-4 text-elder-lg font-semibold motion-safe:transition-colors motion-safe:duration-150",
                  flash === n ? "border-danger bg-danger text-on-danger" : isDone ? "border-primary bg-primary text-on-primary" : "border-ink bg-paper text-ink",
                )}
                style={{ width: DIAMETER, height: DIAMETER }}
              >
                {n}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
