import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import { isLanguage } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";
import { Button } from "@/ui/Button";

import { ClockCanvas } from "./ClockCanvas";
import { INACTIVITY_CHECK_MS, INACTIVITY_HINT_MS } from "./config";
import { canvasSide } from "./geometry";
import { PHASES, type ClockInput } from "./types";
import { useLockPageGestures } from "./useLockPageGestures";
import { useStrokeRecorder } from "./useStrokeRecorder";

function useCanvasSide() {
  const areaRef = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState(0);
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const measure = () => setSide(Math.min(canvasSide(window.innerWidth, window.innerHeight), area.clientHeight));
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(area);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return { areaRef, side };
}

/** Трёхэтапный тест: круг → цифры → стрелки (ТЗ 8.1.2). */
export function ClockTestFlow({ onComplete }: { onComplete: (input: ClockInput) => void }) {
  const { t, i18n } = useTranslation();
  const lang = isLanguage(i18n.language) ? i18n.language : "ru";
  const { recorder, version, undo, clear, nextPhase, refresh } = useStrokeRecorder();
  const [hint, setHint] = useState(false);
  const { areaRef, side } = useCanvasSide();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const dialogOpener = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const lastPromptOrAction = useRef(0);
  const confirmTitleId = useId();
  useLockPageGestures(true);

  const phase = recorder.phase;
  const phaseIndex = PHASES.indexOf(phase);
  const instruction = t(`clock.${phase}`);
  const hasStrokes = recorder.hasStrokes();

  useLayoutEffect(() => {
    headingRef.current?.focus();
  }, [phase]);

  useEffect(() => {
    let timer: number;
    const checkInactivity = () => {
      const elapsed = recorder.elapsed();
      const lastActivity = Math.max(recorder.lastActivity, lastPromptOrAction.current);
      const remaining = INACTIVITY_HINT_MS - (elapsed - lastActivity);
      if (remaining > 0) {
        timer = window.setTimeout(checkInactivity, remaining);
        return;
      }
      if (recorder.isDrawing || dialogRef.current?.open) {
        timer = window.setTimeout(checkInactivity, INACTIVITY_CHECK_MS);
        return;
      }
      setHint(true);
      lastPromptOrAction.current = elapsed;
      void playPhrase(`clock_${phase}`, instruction, lang);
      timer = window.setTimeout(checkInactivity, INACTIVITY_HINT_MS);
    };
    timer = window.setTimeout(checkInactivity, INACTIVITY_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [recorder, phase, instruction, lang]);

  const markActivity = () => {
    lastPromptOrAction.current = recorder.elapsed();
    setHint(false);
  };

  const closeConfirmation = () => {
    dialogRef.current?.close();
    dialogOpener.current?.focus();
    markActivity();
  };

  const advance = () => {
    if (recorder.finished || recorder.phase !== phase || recorder.isDrawing) return;
    setHint(false);
    if (nextPhase()) {
      stopSpeech();
      onComplete(recorder.serialize());
    } else {
      const next = recorder.phase;
      void playPhrase(`clock_${next}`, t(`clock.${next}`), lang);
    }
  };

  const onDone = (event: MouseEvent<HTMLButtonElement>) => {
    const dialog = dialogRef.current;
    if (recorder.finished || recorder.phase !== phase || recorder.isDrawing || dialog?.open) return;
    if (recorder.hasStrokes()) {
      advance();
    } else {
      markActivity();
      dialogOpener.current = event.currentTarget;
      dialog?.showModal();
    }
  };

  // При подсказке или длинной инструкции холст занимает оставшееся место.
  return (
    <main className="mx-auto flex h-dvh max-w-[640px] flex-col gap-2 px-4 py-3">
      <header className="grid shrink-0 grid-cols-[1fr_auto] items-center gap-x-3">
        <p className="text-sm font-semibold text-ink-muted">{t("clock.phaseOf", { n: phaseIndex + 1 })}</p>
        <h1 ref={headingRef} tabIndex={-1} className="col-span-2 row-start-2 text-lg leading-snug font-semibold sm:text-xl">
          {instruction}
        </h1>
        <Button
          variant="quiet"
          className="col-start-2 row-start-1"
          onClick={() => {
            markActivity();
            void playPhrase(`clock_${phase}`, instruction, lang);
          }}
        >
          <span aria-hidden="true">🔊</span>
          {t("elder.repeat")}
        </Button>
      </header>
      <div role="status" className={hint || recorder.limitReached ? "shrink-0 space-y-1 text-sm" : "sr-only"}>
        {hint && (
          <p className="rounded-md border border-apricot bg-apricot-soft px-3 py-2">
            {t("clock.inactivityHint", { instruction })}
          </p>
        )}
        {recorder.limitReached && <p className="text-ink-muted">{t("clock.limitReached")}</p>}
      </div>
      <div ref={areaRef} className="grid min-h-0 flex-1 place-items-center">
        <ClockCanvas
          recorder={recorder}
          version={version}
          side={side}
          label={t("clock.canvasLabel")}
          onStrokeEnd={() => {
            setHint(false);
            refresh();
          }}
        />
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-2">
        <Button className="col-span-2" onClick={onDone}>
          {t("clock.done")}
        </Button>
        <Button
          variant="neutral"
          className="px-3! text-base! leading-tight"
          onClick={() => {
            undo();
            setHint(false);
          }}
          disabled={!hasStrokes}
        >
          {t("clock.undo")}
        </Button>
        <Button
          variant="neutral"
          className="px-3! text-base! leading-tight"
          onClick={() => {
            clear();
            setHint(false);
          }}
          disabled={!hasStrokes}
        >
          {t("clock.restartPhase")}
        </Button>
      </div>
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={confirmTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeConfirmation();
        }}
        className="fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-sm rounded-md border-2 border-ink bg-paper p-4 text-ink shadow-overlay backdrop:bg-ink/40"
      >
        <p id={confirmTitleId} className="text-lg font-semibold">{t("clock.emptyConfirm")}</p>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Button variant="neutral" className="px-3! text-base!" onClick={closeConfirmation}>
            {t("clock.emptyNo")}
          </Button>
          <Button
            className="px-3! text-base!"
            onClick={() => {
              closeConfirmation();
              advance();
            }}
          >
            {t("clock.emptyYes")}
          </Button>
        </div>
      </dialog>
    </main>
  );
}
