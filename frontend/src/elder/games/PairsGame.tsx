import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { EMOJI_POOL } from "./emoji";
import { initialPairs, makeDeck, pairsDone, pairsMetrics, pairsReducer, PAIR_COUNT } from "./pairs";
import type { GameProps } from "./types";
import { useGameClock } from "./useGameClock";

const CLOSE_MS = 1000;
const PRACTICE_PAIRS = 2;

/** «Найди пару»: 12 карточек сеткой 3×4 (тренировка — 4 карточки), несовпавшие закрываются через 1 с (ТЗ 8.4.2). */
export function PairsGame({ practice = false, onFinish }: GameProps) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(pairsReducer, undefined, () => {
    const deck = makeDeck(EMOJI_POOL);
    if (!practice) return initialPairs(deck);
    const two = [...new Set(deck)].slice(0, PRACTICE_PAIRS);
    return initialPairs([two[0]!, two[1]!, two[0]!, two[1]!]);
  });
  const clock = useGameClock();
  const done = pairsDone(state);

  useEffect(() => {
    if (!state.waitingClose) return undefined;
    const id = window.setTimeout(() => dispatch({ type: "close" }), CLOSE_MS);
    return () => window.clearTimeout(id);
  }, [state.waitingClose]);

  useEffect(() => {
    if (!done) return undefined;
    const id = window.setTimeout(
      () => onFinish({ metrics: pairsMetrics(state, clock.elapsed()), startedAt: clock.startDate(), finishedAt: new Date() }),
      700,
    );
    return () => window.clearTimeout(id);
  }, [clock, done, onFinish, state]);

  return (
    <div className="flex flex-col items-center gap-6">
      <p role="status" className="min-h-10 text-center text-elder-lg font-semibold">
        {done ? t("elder.games.done") : `${state.matched.length / 2} / ${practice ? PRACTICE_PAIRS : PAIR_COUNT}`}
      </p>
      <div className={cn("grid w-full max-w-sm gap-3", practice ? "grid-cols-2" : "grid-cols-3")}>
        {state.symbols.map((symbol, card) => {
          const faceUp = state.open.includes(card) || state.matched.includes(card);
          return (
            <button
              key={card}
              type="button"
              aria-label={faceUp ? symbol : t("elder.games.card", { n: card + 1 })}
              aria-pressed={faceUp}
              disabled={state.matched.includes(card) || done}
              onClick={() => dispatch({ type: "flip", card })}
              className={cn(
                "flex aspect-[4/5] min-h-game-card items-center justify-center rounded-lg border-4 text-[2.75rem] select-none motion-safe:transition-colors motion-safe:duration-150",
                state.matched.includes(card) ? "border-primary bg-primary-soft" : faceUp ? "border-ink bg-paper" : "border-ink bg-lake text-on-primary",
              )}
            >
              <span aria-hidden="true">{faceUp ? symbol : ""}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
