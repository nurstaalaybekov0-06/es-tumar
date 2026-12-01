import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { useGameClock } from "../games/useGameClock";
import { BigButton } from "../ui/BigButton";
import { SpokenHeading } from "./SpokenHeading";
import { MEMORIZE_MS, RECALL_PICK, recallGrid, recallMetrics, type RecallSet } from "./recall";

/** Запоминание (ТЗ 8.2): 3 картинки ≥ 96 px вместе 8 секунд с озвучкой, затем — дальше по проверке. */
export function RecallMemorize({ set, onDone }: { set: RecallSet; onDone: () => void }) {
  const { t } = useTranslation();
  const done = useEffectEvent(onDone);
  useEffect(() => {
    const id = window.setTimeout(() => done(), MEMORIZE_MS);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <section className="flex flex-col gap-4">
      <SpokenHeading phrase="recall_encode" text={t("elder.recall.memorize")} />
      <ul className="flex flex-wrap justify-center gap-2">
        {set.targets.map((emoji) => (
          <li key={emoji} className="flex size-28 items-center justify-center rounded-lg bg-paper text-[6rem] leading-none">
            <span role="img" aria-label={emoji}>{emoji}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Вспоминание (ТЗ 8.2): сетка 3×3; «Даяр» активна, только когда выбрано ровно 3. */
export function RecallChoose({ set, onDone }: {
  set: RecallSet;
  onDone: (metrics: { hits: number; duration_ms: number }, timing: { startedAt: Date; finishedAt: Date }) => void;
}) {
  const { t } = useTranslation();
  const [grid] = useState(() => recallGrid(set));
  const [selected, setSelected] = useState<string[]>([]);
  const clock = useGameClock();
  const toggle = (emoji: string) =>
    setSelected((current) =>
      current.includes(emoji) ? current.filter((e) => e !== emoji) : current.length < RECALL_PICK ? [...current, emoji] : current,
    );
  return (
    <section className="flex flex-col gap-6">
      <SpokenHeading phrase="recall_choose" text={t("elder.recall.choose")} />
      <div className="grid grid-cols-3 gap-4">
        {grid.map((emoji) => {
          const on = selected.includes(emoji);
          return (
            <button
              key={emoji}
              type="button"
              aria-pressed={on}
              aria-label={emoji}
              onClick={() => toggle(emoji)}
              className={cn(
                "flex aspect-square min-h-game-tile items-center justify-center rounded-lg border-4 text-[3.25rem] leading-none motion-safe:transition-colors motion-safe:duration-150",
                on ? "border-primary bg-primary-soft outline-2 outline-primary -outline-offset-8" : "border-ink bg-paper",
              )}
            >
              <span aria-hidden="true">{emoji}</span>
            </button>
          );
        })}
      </div>
      <p role="status" className="text-elder-lg">{t("elder.recall.selected", { count: selected.length })}</p>
      <BigButton disabled={selected.length !== RECALL_PICK} onClick={() => onDone(recallMetrics(selected, set, clock.elapsed()), { startedAt: clock.startDate(), finishedAt: new Date() })}>
        {t("elder.recall.ready")}
      </BigButton>
    </section>
  );
}
