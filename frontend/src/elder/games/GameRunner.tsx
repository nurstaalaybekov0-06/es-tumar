import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { isLanguage } from "@/i18n";
import { playPhrase } from "@/lib/voice";

import { BigButton } from "../ui/BigButton";
import { PairsGame } from "./PairsGame";
import { SequenceGame } from "./SequenceGame";
import { TrailGame } from "./TrailGame";
import type { GameResult } from "./types";

export type DailyGame = "sequence" | "pairs" | "trail";
type Stage = "intro" | "practice" | "ready" | "real";

/**
 * Игра с вступлением (ТЗ 8.4): озвученная инструкция и пример → тренировка (не записывается) → настоящая попытка.
 * `onFinish` получает только настоящую попытку.
 */
export function GameRunner({ game, layoutId = 0, onFinish }: { game: DailyGame; layoutId?: number; onFinish: (result: GameResult) => void }) {
  const { t, i18n } = useTranslation();
  const [stage, setStage] = useState<Stage>("intro");
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";
  const instruction = t(`elder.games.${game}.instruction`);
  const afterPractice = useCallback(() => setStage("ready"), []);

  const play = (practice: boolean, done: (r: GameResult) => void) =>
    game === "sequence" ? (
      <SequenceGame key={String(practice)} practice={practice} onFinish={done} />
    ) : game === "pairs" ? (
      <PairsGame key={String(practice)} practice={practice} onFinish={done} />
    ) : (
      <TrailGame key={String(practice)} practice={practice} layoutId={practice ? layoutId + 5 : layoutId} onFinish={done} />
    );

  return (
    <section aria-labelledby="game-title" className="flex flex-col gap-6">
      <h1 id="game-title" className="text-elder-h font-semibold">{t(`elder.games.${game}.title`)}</h1>
      {stage === "intro" && (
        <>
          <p className="text-elder-lg">{instruction}</p>
          <BigButton variant="neutral" onClick={() => void playPhrase(`game_${game}`, instruction, lang)}>🔊 {t("elder.games.listen")}</BigButton>
          <BigButton onClick={() => setStage("practice")}>{t("elder.games.practice")}</BigButton>
        </>
      )}
      {stage === "practice" && (
        <>
          <p className="text-ink-muted">{t("elder.games.practiceNote")}</p>
          {play(true, afterPractice)}
        </>
      )}
      {stage === "ready" && (
        <>
          <p className="text-elder-lg">{t("elder.games.good")}</p>
          <BigButton onClick={() => setStage("real")}>{t("elder.games.startReal")}</BigButton>
        </>
      )}
      {stage === "real" && play(false, onFinish)}
    </section>
  );
}
