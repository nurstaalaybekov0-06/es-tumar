import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { BOX, CIRCLES, initialTrail, LAYOUTS, normalizeLayoutId, trailMetrics, trailReducer } from "./trail";
import type { GameProps } from "./types";
import { useGameClock } from "./useGameClock";

const PRACTICE_CIRCLES = 4;

/** «Соедини по порядку»: 12 кругов ⌀ 64 px (область нажатия 80 px), линия за верными тапами, ошибка — вспышка и вибрация (ТЗ 8.4.3). */
export function TrailGame({ practice = false, layoutId, onFinish }: GameProps<"trail"> & { layoutId: number }) {
  const { t } = useTranslation();
  const layout = LAYOUTS[normalizeLayoutId(layoutId)]!;
  const count = practice ? PRACTICE_CIRCLES : CIRCLES;
  const points = layout.slice(0, count);
  const [state, dispatch] = useReducer(trailReducer, undefined, initialTrail);
  const [flashOff, setFlashOff] = useState(0); // счётчик ошибок, чья вспышка уже погасла
  const done = state.next > count;
  useGameClock<"trail">(
    done ? state.correctAt[count - 1]! : null,
    (shownAt) => trailMetrics(state, shownAt, layoutId),
    onFinish,
  );

  const flash = state.lastError != null && flashOff < state.errors ? state.lastError : null;
  useEffect(() => {
    if (state.lastError == null || state.errors === 0) return undefined;
    navigator.vibrate?.(120);
    const errors = state.errors;
    const id = window.setTimeout(() => setFlashOff(errors), 400);
    return () => {
      window.clearTimeout(id);
      navigator.vibrate?.(0);
    };
  }, [state.errors, state.lastError]);

  const connected = points.slice(0, state.next - 1);
  return (
    <div className="flex flex-col items-center gap-4">
      <p role="status" className="min-h-10 text-center text-elder-lg font-semibold">
        {done ? t("elder.games.done") : t("elder.games.trail.tapOrder")}
        <span className="sr-only">{flash != null && t("elder.games.trail.tryAgain")}</span>
      </p>
      <div className="relative w-[calc(100%+1rem)] max-w-game-board" style={{ aspectRatio: `${BOX.width} / ${BOX.height}` }}>
        <svg viewBox={`0 0 ${BOX.width} ${BOX.height}`} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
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
              aria-disabled={isDone || done}
              onClick={() => { if (!done) dispatch({ type: "tap", n, at: performance.now() }); }}
              className="absolute flex size-game-card -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full touch-manipulation"
              style={{ left: `${(p.x / BOX.width) * 100}%`, top: `${(p.y / BOX.height) * 100}%` }}
            >
              <span
                className={cn(
                  "flex size-game-circle items-center justify-center rounded-full border-4 text-elder-lg font-semibold",
                  flash === n ? "border-danger bg-danger-soft text-ink" : isDone ? "border-primary bg-primary text-on-primary" : "border-ink bg-paper text-ink",
                )}
              >
                {n}
              </span>
              {(flash === n || isDone) && (
                <span aria-hidden="true" className="absolute right-0 top-0 grid size-7 place-items-center rounded-full border-2 border-ink bg-paper text-elder font-bold leading-none">
                  {flash === n ? "×" : "✓"}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
