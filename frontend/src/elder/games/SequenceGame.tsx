import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { initialSequence, randomTarget, sequenceMetrics, sequenceReducer, START_LENGTH, TILES } from "./sequence";
import { playTone } from "./tone";
import type { GameProps } from "./types";
import { useGameClock } from "./useGameClock";

const ON_MS = 700;
const OFF_MS = 300;
const LEAD_MS = 600;

/** «Повтори порядок»: сетка 3×3 плиток ≥ 90 px; подсветка 700 мс + пауза 300 мс с тихим тоном (ТЗ 8.4.1). */
export function SequenceGame({ practice = false, onFinish }: GameProps) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(sequenceReducer, undefined, () => initialSequence(randomTarget(START_LENGTH)));
  const [lit, setLit] = useState<number | null>(null);
  const clock = useGameClock();

  // Показ цепочки: плитки загораются по очереди, затем ждём тапы.
  useEffect(() => {
    if (state.phase !== "show" || state.target.length === 0) return undefined;
    const timers = state.target.flatMap((tile, i) => [
      window.setTimeout(() => {
        setLit(tile);
        playTone(tile);
      }, LEAD_MS + i * (ON_MS + OFF_MS)),
      window.setTimeout(() => setLit(null), LEAD_MS + i * (ON_MS + OFF_MS) + ON_MS),
    ]);
    timers.push(window.setTimeout(() => dispatch({ type: "ready" }), LEAD_MS + state.target.length * (ON_MS + OFF_MS)));
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [state.phase, state.target]);

  const finished = state.phase === "done" || (practice && state.span >= START_LENGTH);
  useEffect(() => {
    if (!finished) return undefined;
    const id = window.setTimeout(
      () => onFinish({ metrics: sequenceMetrics(state, clock.elapsed()), startedAt: clock.startDate(), finishedAt: new Date() }),
      600,
    );
    return () => window.clearTimeout(id);
  }, [clock, finished, onFinish, state]);

  const tap = (tile: number) =>
    dispatch({ type: "tap", tile, at: clock.now(), nextSame: randomTarget(state.length), nextLonger: randomTarget(state.length + 1) });

  return (
    <div className="flex flex-col items-center gap-6">
      <p role="status" className="min-h-10 text-center text-elder-lg font-semibold">
        {finished
          ? t("elder.games.done")
          : state.phase === "show"
            ? t("elder.games.watch")
            : state.attempt === 2 && state.input.length === 0
              ? t("elder.games.again")
              : t("elder.games.yourTurn")}
      </p>
      <div className="grid w-full max-w-sm grid-cols-3 gap-4">
        {Array.from({ length: TILES }, (_, tile) => (
          <button
            key={tile}
            type="button"
            aria-label={t("elder.games.tile", { n: tile + 1 })}
            disabled={state.phase !== "input" || finished}
            onClick={() => tap(tile)}
            className={cn(
              "aspect-square min-h-game-tile rounded-lg border-4 motion-safe:transition-colors motion-safe:duration-150",
              lit === tile ? "border-primary bg-apricot" : "border-ink bg-sage",
              state.phase === "input" && "active:bg-primary-soft",
            )}
          />
        ))}
      </div>
    </div>
  );
}
