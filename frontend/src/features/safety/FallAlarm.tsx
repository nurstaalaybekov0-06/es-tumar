import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { playAlarm } from "@/elder/games/tone";
import { BigButton } from "@/elder/ui/BigButton";
import { useDeviceMe } from "@/elder/useDeviceMe";
import { isLanguage, type Language } from "@/i18n";
import { outbox } from "@/lib/outbox";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { emergencyContacts } from "./contacts";
import { AlarmStatus, CallButtons, HomeCard } from "./ContactBlocks";
import { clearFallAlarm, useFallAlarm } from "./fallAlarmStore";
import { FALL_CONFIG } from "./fallConfig";
import type { FallEvent } from "./fallDetector";
import { locateOnce } from "./heartbeat";
import { fallBody, sendFall, type FallDeps, type FallResponse, type SosPhase } from "./sos";

export interface FallAlarmDeps extends Omit<FallDeps, "onPhase"> {
  /** Громкий сигнал, вибрация и вопрос голосом, пока идёт отсчёт. Возвращает «выключить». */
  signal: (question: string, lang: Language) => () => void;
}

function browserSignal(question: string, lang: Language): () => void {
  const stopBeep = playAlarm(FALL_CONFIG.beep);
  const remind = () => {
    navigator.vibrate?.([...FALL_CONFIG.vibration]);
    void playPhrase("fall_check", question, lang);
  };
  remind();
  const timer = window.setInterval(remind, FALL_CONFIG.repeatMs);
  return () => {
    window.clearInterval(timer);
    stopBeep();
    stopSpeech();
    navigator.vibrate?.(0);
  };
}

const browserDeps: FallAlarmDeps = {
  now: () => new Date(),
  online: () => navigator.onLine,
  locate: () => locateOnce(typeof navigator === "undefined" ? undefined : navigator.geolocation),
  post: async (body) => outbox().post({ kind: "fall", body }),
  signal: browserSignal,
};

/** Глобально на экранах пожилого после согласия (ТЗ 8.9.3): показывается, когда детектор поднял тревогу. */
export function FallAlarm({ deps = browserDeps }: { deps?: FallAlarmDeps }) {
  const event = useFallAlarm();
  if (!event) return null;
  // `key`: новая тревога — новый отсчёт.
  return <FallAlarmDialog key={event.at} event={event} deps={deps} />;
}

function FallAlarmDialog({ event, deps }: { event: FallEvent; deps: FallAlarmDeps }) {
  const { t, i18n } = useTranslation();
  const me = useDeviceMe().data;
  const [left, setLeft] = useState<number>(FALL_CONFIG.alarmSeconds);
  const [phase, setPhase] = useState<SosPhase | null>(null);
  const answered = useRef(false);
  const mounted = useRef(true);
  const stopSignal = useRef<() => void>(() => undefined);
  const question = t("safety.fallQuestion");
  const lang: Language = isLanguage(i18n.language) ? i18n.language : "ky";

  function answer(response: FallResponse) {
    if (answered.current) return;
    answered.current = true;
    stopSignal.current();
    if (response === "confirmed_ok") {
      // Без геолокации: человек ответил сам (ТЗ 8.9.3).
      void deps.post(fallBody("confirmed_ok", event.peakG, null, deps.now())).catch(() => undefined);
      clearFallAlarm();
      return;
    }
    void sendFall(response, event.peakG, { ...deps, onPhase: (next) => { if (mounted.current) setPhase(next); } });
  }

  useEffect(() => {
    mounted.current = true;
    stopSignal.current = deps.signal(question, lang);
    const timer = window.setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1_000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
      stopSignal.current();
    };
    // Сигнал запускается один раз на тревогу; смена языка его не перезапускает.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Нет ответа за отведённое время — сообщаем родным сами.
  useEffect(() => {
    if (left === 0) answer("no_response");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="fall-alarm-title"
      className="fixed inset-0 z-50 overflow-y-auto bg-paper text-elder text-ink"
    >
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-6">
        {phase === null ? (
          <>
            <h1 id="fall-alarm-title" className="text-elder-h font-semibold">{question}</h1>
            <BigButton size="large" onClick={() => answer("confirmed_ok")}>{t("safety.imOk")}</BigButton>
            <BigButton size="large" variant="danger" onClick={() => answer("needs_help")}>{t("safety.needHelp")}</BigButton>
            <p role="timer" aria-live="off" className="text-elder-lg tabular-nums">
              {t("safety.fallCountdown", { count: left })}
            </p>
          </>
        ) : (
          <>
            <h1 id="fall-alarm-title" className="sr-only">{question}</h1>
            <AlarmStatus phase={phase} />
            {me && <CallButtons relatives={emergencyContacts(me.relatives)} />}
            {me && <HomeCard me={me} />}
            <BigButton variant="neutral" onClick={clearFallAlarm}>{t("safety.close")}</BigButton>
          </>
        )}
      </div>
    </div>
  );
}
