import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import type { Schemas } from "@/api/client";
import { ClockTestFlow } from "@/features/clock/ClockTestFlow";

import { AssistedGate } from "../check/AssistedGate";
import { OrientationTest } from "../check/OrientationTest";
import { recallSet } from "../check/recall";
import { RecallChoose, RecallMemorize } from "../check/RecallGame";
import { WellbeingCheck, type WellbeingContext } from "../check/WellbeingCheck";
import { ElderLayout } from "../ElderLayout";
import { safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import { saveClock, saveGame, type StepResult } from "./api";
import { ProgressDots, SessionUnavailable, StartError } from "./SessionParts";
import { checkSteps, missingCheckSteps, progressSteps } from "./steps";
import { useSessionRun } from "./useSessionRun";

/** `/app/check` — ежемесячная проверка (ТЗ 8.5, `kind=screening`, ≈ 8 минут). */
export function CheckPage() {
  const me = useDeviceMe();
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <CheckFlow me={me.data} />;
}

export function CheckFlow({ me }: { me: Schemas["DeviceMe"] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const steps = useMemo(() => checkSteps(me.support_level), [me.support_level]);
  const { start, complete, finish } = useSessionRun("screening");
  const [index, setIndex] = useState(0);
  const [assisted, setAssisted] = useState(false);
  const [failedContext, setFailedContext] = useState<WellbeingContext | null>(null);
  const stepStartedAt = useRef(new Date());
  // Набор картинок чередуется по номеру проверки (ТЗ 8.2).
  const set = useMemo(() => recallSet(me.screenings_done), [me.screenings_done]);
  const timeZone = safeTimeZone(me.timezone);
  const step = steps?.[index];
  const next = useCallback(() => {
    stepStartedAt.current = new Date();
    setIndex((i) => i + 1);
  }, []);
  const memorized = useCallback(() => {
    complete("memorize");
    next();
  }, [complete, next]);

  useEffect(() => {
    // Завершаем только полностью пройденную проверку: она сбрасывает `test_requested_at` и баннер (ТЗ 8.5).
    if (step === "done" && steps) void finish(steps, missingCheckSteps(steps));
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
  const timed = (metrics: StepResult["metrics"]): StepResult => ({ metrics, startedAt: stepStartedAt.current, finishedAt: new Date() });

  // Тест часов (8.1.2) — свой полноэкранный холст.
  if (step === "clock") {
    return (
      <ClockTestFlow
        onComplete={(input) => {
          complete("clock", (id) => saveClock(id, input));
          next();
        }}
      />
    );
  }

  return (
    <ElderLayout>
      <ProgressDots steps={progressSteps(steps)} current={step} />
      {step === "assisted" && (
        <AssistedGate
          kind="screening"
          onChoose={(value) => {
            setAssisted(value);
            next();
          }}
        />
      )}
      {step === "intro" && (
        <section className="flex flex-col gap-6">
          <h1 className="text-elder-h font-semibold">{t("session.checkIntro")}</h1>
          <BigButton onClick={next}>{t("session.start")}</BigButton>
        </section>
      )}
      {step === "wellbeing" &&
        (failedContext ? (
          <StartError onRetry={() => void begin(failedContext)} />
        ) : (
          <WellbeingCheck
            mode="screening"
            wearsGlasses={me.wears_glasses}
            hearingAid={me.hearing_aid}
            onDone={(c) => void begin(c)}
            onPostpone={() => void navigate("/app")}
          />
        ))}
      {step === "memorize" && <RecallMemorize set={set} onDone={memorized} />}
      {/* Шаг 4: шапки с часами и датой здесь нет — время человек называет сам (ТЗ 8.5). */}
      {step === "orientation" && (
        <OrientationTest
          timeZone={timeZone}
          onDone={(metrics) => {
            complete("orientation", (id) => saveGame("orientation", id, timed(metrics)));
            next();
          }}
        />
      )}
      {step === "recall" && (
        <RecallChoose
          set={set}
          onDone={(metrics) => {
            complete("recall", (id) => saveGame("recall", id, timed(metrics)));
            next();
          }}
        />
      )}
      {/* После проверки — только «Спасибо», без баллов (ТЗ 5.3). */}
      {step === "done" && <h1 className="text-elder-h font-semibold">{t("elder.thanks")}</h1>}
    </ElderLayout>
  );
}
