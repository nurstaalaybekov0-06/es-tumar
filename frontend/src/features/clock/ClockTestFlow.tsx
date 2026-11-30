import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { isLanguage, type Language } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";
import { Button } from "@/ui/Button";

import { ClockCanvas } from "./ClockCanvas";
import { INACTIVITY_CHECK_MS, INACTIVITY_HINT_MS } from "./config";
import { canvasSide } from "./geometry";
import type { ClockInput } from "./types";
import { PHASES } from "./types";
import { useLockPageGestures } from "./useLockPageGestures";
import { useStrokeRecorder } from "./useStrokeRecorder";

function useCanvasSide(): number {
  const [side, setSide] = useState(() => canvasSide(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const onResize = () => setSide(canvasSide(window.innerWidth, window.innerHeight));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return side;
}

/** Трёхэтапный тест: круг → цифры → стрелки (ТЗ 8.1.2). */
export function ClockTestFlow({ onComplete }: { onComplete: (input: ClockInput) => void }) {
  const { t, i18n } = useTranslation();
  const lang: Language = isLanguage(i18n.language) ? i18n.language : "ru";
  const { recorder, version, undo, clear, nextPhase, refresh } = useStrokeRecorder();
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [hint, setHint] = useState(false);
  const side = useCanvasSide();
  useLockPageGestures(true);

  const phase = recorder.phase;
  const phaseIndex = PHASES.indexOf(phase);
  const instruction = t(`clock.${phase}`);

  // Инструкция этапа озвучивается при показе (первый этап — после нажатия «Начать», жест уже был).
  useEffect(() => {
    void playPhrase(`clock_${phase}`, instruction, lang);
    return stopSpeech;
  }, [phase, instruction, lang]);

  // 3 минуты без активности — мягкая подсказка голосом и текстом.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!recorder.isDrawing && recorder.elapsed() - recorder.lastActivity >= INACTIVITY_HINT_MS) {
        setHint(true);
        recorder.lastActivity = recorder.elapsed(); // следующая подсказка — ещё через 3 минуты
        void playPhrase(`clock_${phase}`, instruction, lang);
      }
    }, INACTIVITY_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [recorder, phase, instruction, lang]);

  const advance = () => {
    setConfirmEmpty(false);
    setHint(false);
    if (nextPhase()) onComplete(recorder.serialize());
  };

  const onDone = () => {
    if (!recorder.hasStrokes()) setConfirmEmpty(true);
    else advance();
  };

  // Прокрутка страницы на время теста запрещена (ТЗ 8.1.2), поэтому всё должно помещаться в один экран.
  return (
    <section className="mx-auto flex min-h-dvh max-w-[640px] flex-col items-center gap-3 px-4 py-3">
      <div className="flex w-full items-center justify-between gap-3">
        <p className="text-sm font-semibold text-ink-muted">{t("clock.phaseOf", { n: phaseIndex + 1 })}</p>
        <Button variant="quiet" onClick={() => void playPhrase(`clock_${phase}`, instruction, lang)}>
          <span aria-hidden="true">🔊</span>
          {t("elder.repeat")}
        </Button>
      </div>
      <h2 className="w-full text-xl leading-snug font-semibold" aria-live="polite">
        {instruction}
      </h2>
      {hint && (
        <p role="status" className="w-full rounded-md border-2 border-apricot bg-apricot-soft px-4 py-3 text-base">
          {t("clock.inactivityHint", { instruction })}
        </p>
      )}
      <ClockCanvas
        recorder={recorder}
        version={version}
        side={side}
        label={t("clock.canvasLabel")}
        onStrokeEnd={() => {
          setHint(false);
          setConfirmEmpty(false);
          refresh();
        }}
      />
      {recorder.limitReached && (
        <p role="status" className="w-full text-base text-ink-muted">
          {t("clock.limitReached")}
        </p>
      )}
      {confirmEmpty ? (
        <div
          role="alertdialog"
          aria-label={t("clock.emptyConfirm")}
          className="w-full rounded-md border-2 border-ink bg-paper p-4 shadow-overlay"
        >
          <p className="text-lg font-semibold">{t("clock.emptyConfirm")}</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <Button className="px-3 text-base" onClick={advance}>
              {t("clock.emptyYes")}
            </Button>
            <Button variant="neutral" className="px-3 text-base" onClick={() => setConfirmEmpty(false)}>
              {t("clock.emptyNo")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid w-full grid-cols-2 gap-3">
          <Button className="col-span-2" onClick={onDone}>
            {t("clock.done")}
          </Button>
          <Button variant="neutral" className="px-3 text-base" onClick={undo} disabled={!recorder.hasStrokes()}>
            {t("clock.undo")}
          </Button>
          <Button variant="neutral" className="px-3 text-base" onClick={clear} disabled={!recorder.hasStrokes()}>
            {t("clock.restartPhase")}
          </Button>
        </div>
      )}
    </section>
  );
}
