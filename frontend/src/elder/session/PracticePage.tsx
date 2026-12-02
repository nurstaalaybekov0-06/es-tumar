import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import type { Schemas } from "@/api/client";

import { AssistedGate } from "../check/AssistedGate";
import { SpokenHeading } from "../check/SpokenHeading";
import { WellbeingCheck } from "../check/WellbeingCheck";
import { ElderLayout } from "../ElderLayout";
import { GameRunner, type DailyGame } from "../games/GameRunner";
import { layoutOfDay } from "../games/trail";
import { localIsoDate, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe, useDeviceSession } from "../useDeviceMe";
import { saveGame } from "./api";
import { ProgressDots, SessionError, SessionFinish, SessionUnavailable } from "./SessionParts";
import { DAILY_GAMES, practiceSteps, progressSteps } from "./steps";
import { useSessionRun, useSessionStart, useSessionStep } from "./useSessionRun";

/** `/app/practice` — ежедневное занятие (ТЗ 8.5, `kind=daily`). */
export function PracticePage() {
  const me = useDeviceMe();
  const { version } = useDeviceSession();
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <PracticeFlow key={`${me.data.id}:${me.data.support_level}:${version}`} me={me.data} />;
}

export function PracticeFlow({ me }: { me: Schemas["DeviceMe"] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [steps] = useState(() => practiceSteps(me.support_level));
  const { start, complete, finish } = useSessionRun("daily");
  const { step, advance } = useSessionStep(steps);
  const [assisted, setAssisted] = useState(false);
  const { begin, starting, failedContext } = useSessionStart(start, assisted, advance);
  const [layoutId, setLayoutId] = useState(0);
  const gameHeading = useRef<HTMLDivElement>(null);

  const close = useCallback(() => steps ? finish(steps) : Promise.resolve(), [finish, steps]);
  useEffect(() => () => {
    // Браузерная кнопка «Назад» тоже должна сохранить завершённые игры.
    void close().catch(() => undefined);
  }, [close]);
  useLayoutEffect(() => {
    const heading = gameHeading.current?.querySelector("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
  }, [step]);

  if (!steps || !step) return <SessionUnavailable />;

  const exit = () => {
    void close().catch(() => undefined);
    void navigate("/app");
  };

  const progress = progressSteps(steps);
  const game = (DAILY_GAMES as readonly string[]).includes(step) ? (step as DailyGame) : null;

  return (
    <ElderLayout exit={step === "done" ? undefined : { label: t("session.exit"), onExit: exit }}>
      <ProgressDots steps={progress} current={step} />
      {step === "assisted" && (
        <AssistedGate
          kind="daily"
          onChoose={(value) => {
            if (advance()) setAssisted(value);
          }}
        />
      )}
      {step === "intro" && (
        <section className="flex flex-col gap-6">
          <SpokenHeading phrase="practice_intro" text={t("games.practiceIntro")} />
          <BigButton onClick={advance}>{t("session.start")}</BigButton>
        </section>
      )}
      {step === "wellbeing" &&
        (failedContext ? (
          <SessionError onRetry={() => void begin(failedContext)} />
        ) : (
          <WellbeingCheck mode="daily" wearsGlasses={me.wears_glasses} hearingAid={me.hearing_aid} disabled={starting} onDone={(c) => void begin(c)} />
        ))}
      {game && (
        <div ref={gameHeading}>
          <GameRunner
            key={game}
            game={game}
            layoutId={layoutId}
            onFinish={(result) => {
              if (!complete(game, (id, token) => saveGame(game, id, result, token))) return;
              if (game === "pairs") {
                setLayoutId(layoutOfDay(me.id, localIsoDate(new Date(), safeTimeZone(me.timezone))));
              }
              advance();
            }}
          />
        </div>
      )}
      {step === "done" && <SessionFinish close={close} thanks={t("games.seeYouTomorrow")} />}
    </ElderLayout>
  );
}
