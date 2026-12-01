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
export function SequenceGame({ practice = false, onFinish }: GameProps<"sequence">) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(sequenceReducer, undefined, () => initialSequence(randomTarget(START_LENGTH)));
  const [lit, setLit] = useState<number | null>(null);
  const finished = state.phase === "done" || (practice && state.span >= START_LENGTH);
  useGameClock<"sequence">(
    finished ? state.lastTapAt : null,
    (shownAt) => sequenceMetrics(state, state.lastTapAt! - shownAt),
    onFinish,
  );

  // Показ цепочки: плитки загораются по очереди, затем ждём тапы.
  useEffect(() => {
    if (finished || state.phase !== "show") return undefined;
    let stopTone: (() => void) | undefined;
    const timers = state.target.flatMap((tile, i) => [
      window.setTimeout(() => {
        setLit(tile);
        stopTone = playTone(tile);
      }, LEAD_MS + i * (ON_MS + OFF_MS)),
      window.setTimeout(() => setLit(null), LEAD_MS + i * (ON_MS + OFF_MS) + ON_MS),
    ]);
    timers.push(window.setTimeout(
      () => dispatch({ type: "ready", at: performance.now() }),
      LEAD_MS + state.target.length * (ON_MS + OFF_MS),
    ));
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      stopTone?.();
    };
  }, [finished, state.phase, state.target]);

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
      <p role="status" className="sr-only">{lit != null && t("elder.games.tileLit", { n: lit + 1 })}</p>
      {/* По 8 px от внешних краёв на 320 px: 3 × 90 + 2 × 16 = 302 px. */}
      <div className="grid w-[calc(100%+1rem)] max-w-sm grid-cols-3 gap-4">
        {Array.from({ length: TILES }, (_, tile) => (
          <button
            key={tile}
            type="button"
            aria-label={t("elder.games.tile", { n: tile + 1 })}
            disabled={state.phase !== "input" || finished}
            onClick={() => dispatch({
              type: "tap",
              tile,
              at: performance.now(),
              nextSame: randomTarget(state.length),
              nextLonger: randomTarget(state.length + 1),
            })}
            className={cn(
              "grid aspect-square min-h-game-tile min-w-game-tile place-items-center rounded-lg border-4 touch-manipulation",
              lit === tile ? "border-primary bg-apricot" : "border-ink bg-sage",
              state.phase === "input" && "active:bg-primary-soft",
            )}
          >
            {lit === tile && <span aria-hidden="true" className="size-6 rounded-full bg-ink" />}
          </button>
        ))}
      </div>
    </div>
  );
}
