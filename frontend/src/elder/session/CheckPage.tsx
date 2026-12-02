import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import type { Schemas } from "@/api/client";
import { ClockTestFlow } from "@/features/clock/ClockTestFlow";

import { AssistedGate } from "../check/AssistedGate";
import { OrientationTest } from "../check/OrientationTest";
import { MIN_RECALL_DELAY_MS, recallSet } from "../check/recall";
import { RecallChoose, RecallMemorize } from "../check/RecallGame";
import { SpokenHeading } from "../check/SpokenHeading";
import { WellbeingCheck } from "../check/WellbeingCheck";
import { ElderLayout } from "../ElderLayout";
import { safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe, useDeviceSession } from "../useDeviceMe";
import { saveClock, saveGame } from "./api";
import { ProgressDots, SessionError, SessionFinish, SessionUnavailable } from "./SessionParts";
import { checkSteps, missingCheckSteps, progressSteps } from "./steps";
import { useSessionRun, useSessionStart, useSessionStep } from "./useSessionRun";

/** `/app/check` — ежемесячная проверка (ТЗ 8.5, `kind=screening`, ≈ 8 минут). */
export function CheckPage() {
  const me = useDeviceMe();
  const { version } = useDeviceSession();
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <CheckFlow key={`${me.data.id}:${me.data.support_level}:${version}`} me={me.data} />;
}

export function CheckFlow({ me }: { me: Schemas["DeviceMe"] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [steps] = useState(() => checkSteps(me.support_level));
  const { start, complete, finish } = useSessionRun("screening");
  const { step, advance } = useSessionStep(steps);
  const [assisted, setAssisted] = useState(false);
  const { begin, starting, failedContext } = useSessionStart(start, assisted, advance);
  const [recallAt, setRecallAt] = useState<number | null>(null);
  const [recallReady, setRecallReady] = useState(false);
  const waitHeading = useRef<HTMLHeadingElement>(null);
  const [set] = useState(() => recallSet(me.screenings_done));
  const timeZone = safeTimeZone(me.timezone);

  const close = useCallback(() => steps ? finish(steps, missingCheckSteps(steps)) : Promise.resolve(), [finish, steps]);
  useEffect(() => {
    if (step !== "recall" || recallAt === null) return;
    const timer = window.setTimeout(() => setRecallReady(true), Math.max(0, recallAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [step, recallAt]);
  useLayoutEffect(() => {
    if (step === "recall" && !recallReady) waitHeading.current?.focus();
  }, [step, recallReady]);

  if (!steps || !step) return <SessionUnavailable />;


  const progress = <ProgressDots steps={progressSteps(steps)} current={step} />;
  if (step === "clock") {
    return (
      <ClockTestFlow
        elderProgress={progress}
        onComplete={(input) => {
          if (complete("clock", (id, token) => saveClock(id, input, token))) advance();
        }}
      />
    );
  }

  return (
    <ElderLayout>
      {progress}
      {step === "assisted" && (
        <AssistedGate
          kind="screening"
          onChoose={(value) => {
            if (advance()) setAssisted(value);
          }}
        />
      )}
      {step === "intro" && (
        <section className="flex flex-col gap-6">
          <SpokenHeading phrase="check_intro" text={t("session.checkIntro")} />
          <BigButton onClick={advance}>{t("session.start")}</BigButton>
        </section>
      )}
      {step === "wellbeing" &&
        (failedContext ? (
          <SessionError onRetry={() => void begin(failedContext)} />
        ) : (
          <WellbeingCheck
            mode="screening"
            wearsGlasses={me.wears_glasses}
            hearingAid={me.hearing_aid}
            gender={me.grammatical_gender}
            disabled={starting}
            onDone={(c) => void begin(c)}
            onPostpone={() => void navigate("/app")}
          />
        ))}
      {step === "memorize" && (
        <RecallMemorize set={set} onDone={() => {
          if (!complete("memorize")) return;
          setRecallAt(Date.now() + MIN_RECALL_DELAY_MS);
          advance();
        }} />
      )}
      {/* Шаг 4: шапки с часами и датой здесь нет — время человек называет сам (ТЗ 8.5). */}
      {step === "orientation" && (
        <OrientationTest
          timeZone={timeZone}
          onDone={(metrics, timing) => {
            if (complete("orientation", (id, token) => saveGame("orientation", id, { ...timing, metrics }, token))) advance();
          }}
        />
      )}
      {step === "recall" && (recallReady ? (
        <RecallChoose
          set={set}
          onDone={(metrics, timing) => {
            if (complete("recall", (id, token) => saveGame("recall", id, { ...timing, metrics }, token))) advance();
          }}
        />
      ) : <h1 ref={waitHeading} tabIndex={-1} className="text-elder-h font-semibold">{t("session.recallWait")}</h1>)}
      {step === "done" && <SessionFinish close={close} thanks={t("elder.thanks")} />}
    </ElderLayout>
  );
}
