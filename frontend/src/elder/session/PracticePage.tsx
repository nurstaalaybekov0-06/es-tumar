import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import type { Schemas } from "@/api/client";

import { AssistedGate } from "../check/AssistedGate";
import { WellbeingCheck, type WellbeingContext } from "../check/WellbeingCheck";
import { ElderLayout } from "../ElderLayout";
import { GameRunner, type DailyGame } from "../games/GameRunner";
import { layoutOfDay } from "../games/trail";
import { localIsoDate, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import { saveGame } from "./api";
import { ProgressDots, SessionUnavailable, StartError } from "./SessionParts";
import { DAILY_GAMES, practiceSteps, progressSteps } from "./steps";
import { useSessionRun } from "./useSessionRun";

/** `/app/practice` — ежедневное занятие (ТЗ 8.5, `kind=daily`). */
export function PracticePage() {
  const me = useDeviceMe();
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <PracticeFlow me={me.data} />;
}

export function PracticeFlow({ me }: { me: Schemas["DeviceMe"] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const steps = useMemo(() => practiceSteps(me.support_level), [me.support_level]);
  const { start, complete, finish } = useSessionRun("daily");
  const [index, setIndex] = useState(0);
  const [assisted, setAssisted] = useState(false);
  const [failedContext, setFailedContext] = useState<WellbeingContext | null>(null);
  const layoutId = useMemo(() => layoutOfDay(me.id, localIsoDate(new Date(), safeTimeZone(me.timezone))), [me.id, me.timezone]);
  const next = useCallback(() => setIndex((i) => i + 1), []);
  const step = steps?.[index];

  useEffect(() => {
    if (step === "done" && steps) void finish(steps);
  }, [finish, step, steps]);

  if (!steps || !step) return <SessionUnavailable />;

  const begin = async (context: WellbeingContext) => {
    try {
      setFailedContext(null);
      if (!(await start(context, assisted))) return;
      complete("wellbeing");
      next();
    } catch {
      setFailedContext(context);
    }
  };
  // «Выйти»: результаты завершённых игр уже отправлены, сессия закрывается с пропуском остальных (ТЗ 8.5).
  const exit = () => {
    void finish(steps);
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
            setAssisted(value);
            next();
          }}
        />
      )}
      {step === "intro" && (
        <section className="flex flex-col gap-6">
          <h1 className="text-elder-h font-semibold">{t("games.practiceIntro")}</h1>
          <BigButton onClick={next}>{t("session.start")}</BigButton>
        </section>
      )}
      {step === "wellbeing" &&
        (failedContext ? (
          <StartError onRetry={() => void begin(failedContext)} />
        ) : (
          <WellbeingCheck mode="daily" wearsGlasses={me.wears_glasses} hearingAid={me.hearing_aid} onDone={(c) => void begin(c)} />
        ))}
      {game && (
        <GameRunner
          key={game}
          game={game}
          layoutId={layoutId}
          onFinish={(result) => {
            complete(game, (id) => saveGame(game, id, result));
            next();
          }}
        />
      )}
      {step === "done" && <h1 className="text-elder-h font-semibold">{t("games.seeYouTomorrow")}</h1>}
    </ElderLayout>
  );
}
