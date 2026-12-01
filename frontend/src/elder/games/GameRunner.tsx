import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { isLanguage } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { BigButton } from "../ui/BigButton";
import { GameExample } from "./GameExample";
import { PairsGame } from "./PairsGame";
import { SequenceGame } from "./SequenceGame";
import { TrailGame } from "./TrailGame";
import { unlockTone } from "./tone";
import type { DailyGame, GameResult } from "./types";

export type { DailyGame } from "./types";
type Stage = "intro" | "practice" | "ready" | "real";
type RunnerProps = { game: DailyGame; layoutId?: number; onFinish: (result: GameResult) => void };

/**
 * Игра с вступлением (ТЗ 8.4): озвученная инструкция и пример → тренировка (не записывается) → настоящая попытка.
 * `onFinish` получает только настоящую попытку.
 */
export function GameRunner(props: RunnerProps) {
  return <GameRun key={`${props.game}:${props.layoutId ?? 0}`} {...props} />;
}

function GameRun({ game, layoutId = 0, onFinish }: RunnerProps) {
  const { t, i18n } = useTranslation();
  const [stage, setStage] = useState<Stage>("intro");
  const [example, setExample] = useState(0);
  const titleId = useId();
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";
  const instruction = t(`elder.games.${game}.instruction`);
  const afterPractice = useCallback(() => setStage("ready"), []);
  const speak = useCallback(() => {
    void playPhrase(`${game}_rules`, instruction, lang);
  }, [game, instruction, lang]);

  useEffect(() => {
    if (stage !== "intro") return undefined;
    speak();
    return stopSpeech;
  }, [speak, stage]);

  function start(stage: "practice" | "real") {
    if (game === "sequence") unlockTone();
    setStage(stage);
  }

  const play = (practice: boolean, done: (r: GameResult) => void) =>
    game === "sequence" ? (
      <SequenceGame key={String(practice)} practice={practice} onFinish={done} />
    ) : game === "pairs" ? (
      <PairsGame key={String(practice)} practice={practice} onFinish={done} />
    ) : (
      <TrailGame key={String(practice)} practice={practice} layoutId={practice ? layoutId + 5 : layoutId} onFinish={done} />
    );

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-6">
      <h1 id={titleId} className="text-elder-h font-semibold">{t(`elder.games.${game}.title`)}</h1>
      {stage === "intro" && (
        <>
          <p className="text-elder-lg">{instruction}</p>
          <BigButton variant="neutral" className="min-h-game-card" onClick={speak}>
            <span aria-hidden="true">🔊</span> {t("elder.repeat")}
          </BigButton>
          <BigButton variant="neutral" className="min-h-game-card" onClick={() => setExample((n) => n + 1)}>
            {t("elder.games.example")}
          </BigButton>
          {example > 0 && <GameExample key={example} game={game} />}
          <BigButton className="min-h-game-card" onClick={() => start("practice")}>{t("elder.games.practice")}</BigButton>
        </>
      )}
      {stage === "practice" && (
        <>
          <p className="text-elder text-ink-muted">{t("elder.games.practiceNote")}</p>
          {play(true, afterPractice)}
        </>
      )}
      {stage === "ready" && (
        <>
          <p role="status" className="text-elder-lg">{t("elder.games.practiceDone")}</p>
          <BigButton className="min-h-game-card" onClick={() => start("real")}>{t("elder.games.startReal")}</BigButton>
        </>
      )}
      {stage === "real" && play(false, onFinish)}
    </section>
  );
}
