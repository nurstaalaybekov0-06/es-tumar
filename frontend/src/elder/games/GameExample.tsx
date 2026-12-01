import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import type { DailyGame } from "./types";

// Сколько каждый кадр остаётся на экране. Последний кадр виден до перехода к тренировке.
const FRAME_MS: Record<DailyGame, readonly number[]> = {
  sequence: [700, 300, 700, 500, 700, 300, 700],
  pairs: [600, 1000, 500, 600],
  trail: [700, 700],
};

export function GameExample({ game }: { game: DailyGame }) {
  const { t } = useTranslation();
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const delay = FRAME_MS[game][frame];
    if (delay == null) return undefined;
    const timer = window.setTimeout(() => setFrame(frame + 1), delay);
    return () => window.clearTimeout(timer);
  }, [frame, game]);

  return (
    <figure className="flex flex-col items-center gap-4">
      <figcaption className="text-center text-elder">{t(`elder.games.${game}.exampleText`)}</figcaption>
      <div aria-hidden="true" className="relative grid w-full max-w-64 grid-cols-3 gap-2">
        {game === "sequence" && Array.from({ length: 9 }, (_, i) => {
          const active = (i === 0 && (frame === 0 || frame === 4 || frame === 7))
            || (i === 4 && (frame === 2 || frame >= 6));
          const repeated = frame >= 4 && active;
          return (
            <span key={i} className={cn(
              "grid aspect-square place-items-center rounded-md border-4 border-ink text-elder",
              active ? "bg-apricot" : "bg-sage",
            )}>
              {active && (repeated ? "✓" : "●")}
            </span>
          );
        })}
        {game === "pairs" && ["🍎", "🍐", "🍎"].map((symbol, i) => {
          const faceUp = i === 0 ? frame !== 2 : i === 1 ? frame === 1 : frame === 4;
          return (
            <span key={i} className={cn(
              "grid aspect-square place-items-center rounded-md border-4 border-ink text-elder-h",
              faceUp ? "bg-paper" : "bg-lake text-on-primary",
            )}>
              {faceUp ? symbol : "?"}
            </span>
          );
        })}
        {game === "trail" && (
          <>
            <svg viewBox="0 0 300 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
              <line x1="50" y1="50" x2={50 + 100 * frame} y2="50" stroke="var(--color-primary)" strokeWidth={5} />
            </svg>
            {[1, 2, 3].map((number) => (
              <span key={number} className={cn(
                "relative mx-auto grid size-game-circle place-items-center rounded-full border-4 text-elder-lg font-semibold",
                number <= frame + 1 ? "border-primary bg-primary text-on-primary" : "border-ink bg-paper",
              )}>
                {number}
              </span>
            ))}
          </>
        )}
      </div>
    </figure>
  );
}
