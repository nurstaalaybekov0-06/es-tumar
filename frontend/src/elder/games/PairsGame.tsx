import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { EMOJI_POOL } from "./emoji";
import { initialPairs, makeDeck, pairsDone, pairsMetrics, pairsReducer } from "./pairs";
import type { GameProps } from "./types";
import { useGameClock } from "./useGameClock";

const CLOSE_MS = 1000;
const PRACTICE_PAIRS = 2;

/** «Найди пару»: 12 карточек сеткой 3×4 (тренировка — 4 карточки), несовпавшие закрываются через 1 с (ТЗ 8.4.2). */
export function PairsGame({ practice = false, onFinish }: GameProps<"pairs">) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(pairsReducer, undefined, () => {
    const deck = makeDeck(EMOJI_POOL);
    if (!practice) return initialPairs(deck);
    const two = [...new Set(deck)].slice(0, PRACTICE_PAIRS);
    return initialPairs([two[0]!, two[1]!, two[0]!, two[1]!]);
  });
  const done = pairsDone(state);
  useGameClock<"pairs">(
    done ? state.lastMoveAt : null,
    (shownAt) => pairsMetrics(state, state.lastMoveAt! - shownAt),
    onFinish,
  );

  useEffect(() => {
    if (!state.waitingClose) return undefined;
    const id = window.setTimeout(() => dispatch({ type: "close" }), CLOSE_MS);
    return () => window.clearTimeout(id);
  }, [state.waitingClose]);

  const openSymbols = state.open.map((card) => t(`elder.games.symbols.${state.symbols[card]}`)).join(", ");
  const status = done ? "done"
    : state.waitingClose ? "pairs.closing"
    : state.open.length === 1 ? "pairs.second" : "pairs.open";

  return (
    <div className="flex flex-col items-center gap-6">
      <p role="status" className="min-h-10 text-center text-elder-lg font-semibold">
        {t(`elder.games.${status}`)}
        <span className="sr-only">{openSymbols && ` ${openSymbols}`}</span>
      </p>
      <div className={cn("grid w-full max-w-sm gap-4", practice ? "grid-cols-2" : "grid-cols-3")}>
        {state.symbols.map((symbol, card) => {
          const matched = state.matched.includes(card);
          const faceUp = state.open.includes(card) || matched;
          const name = t("elder.games.card", { n: card + 1 });
          const symbolName = faceUp ? t(`elder.games.symbols.${symbol}`) : "";
          return (
            <button
              key={card}
              type="button"
              aria-label={matched
                ? t("elder.games.pairs.matchedCard", { name, symbol: symbolName })
                : faceUp ? `${name}: ${symbolName}` : name}
              aria-pressed={faceUp}
              aria-disabled={faceUp || state.waitingClose || done}
              onClick={() => dispatch({ type: "flip", card, at: performance.now() })}
              className={cn(
                "relative flex aspect-[4/5] min-h-game-card min-w-game-card items-center justify-center rounded-lg border-4 text-elder-xl select-none touch-manipulation",
                matched ? "border-primary bg-primary-soft" : faceUp ? "border-ink bg-paper" : "border-ink bg-lake text-on-primary",
              )}
            >
              <span aria-hidden="true">{faceUp ? symbol : "?"}</span>
              {matched && <span aria-hidden="true" className="absolute right-1 top-0 text-elder font-bold text-ink">✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
