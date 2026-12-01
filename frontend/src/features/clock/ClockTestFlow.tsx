import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { BigButton, BigLink } from "@/elder/ui/BigButton";
import { isLanguage } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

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

function ClockButton({ elder, variant, size, ...props }: ComponentProps<typeof Button> & { elder: boolean }) {
  if (elder) return <BigButton variant={variant === undefined ? "primary" : "neutral"} {...props} />;
  return <Button variant={variant} size={size} {...props} />;
}

/** Трёхэтапный тест: круг → цифры → стрелки (ТЗ 8.1.2). */
export function ClockTestFlow({ onComplete, elderProgress }: {
  onComplete: (input: ClockInput) => void;
  elderProgress?: ReactNode;
}) {
  const elder = elderProgress != null;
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
    if (!elder) return;
    const timer = window.setTimeout(() => void playPhrase(`clock_${phase}`, instruction, lang), 0);
    return () => {
      window.clearTimeout(timer);
      stopSpeech();
    };
  }, [elder, instruction, lang, phase]);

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
    } else if (!elder) {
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

  const repeat = (
    <ClockButton
      elder={elder}
      variant="quiet"
      className={elder ? "px-2 text-elder" : "col-start-2 row-start-1"}
      onClick={() => {
        markActivity();
        void playPhrase(`clock_${phase}`, instruction, lang);
      }}
    >
      <span aria-hidden="true">🔊</span>
      {t("elder.repeat")}
    </ClockButton>
  );

  // При подсказке или длинной инструкции холст занимает оставшееся место.
  return (
    <main className={cn("mx-auto flex h-dvh max-w-clock-test flex-col py-3", elder ? "gap-3 bg-paper px-3 text-elder" : "gap-2 px-4")}>
      {elder && (
        <>
          <div className="grid shrink-0 grid-cols-2 gap-4">
            <BigLink to="/app" variant="neutral" className="px-2 text-elder">{t("elder.home")}</BigLink>
            {repeat}
          </div>
          {elderProgress}
        </>
      )}
      <header className={cn("grid shrink-0 items-center", elder ? "gap-4" : "grid-cols-[1fr_auto] gap-x-3")}>
        <p className={cn("font-semibold text-ink-muted", !elder && "text-sm")}>{t("clock.phaseOf", { n: phaseIndex + 1 })}</p>
        <h1 ref={headingRef} tabIndex={-1} className={cn("font-semibold", elder ? "text-elder-h" : "col-span-2 row-start-2 text-lg leading-snug sm:text-xl")}>
          {instruction}
        </h1>
        {!elder && repeat}
      </header>
      <div role="status" className={hint || recorder.limitReached ? cn("shrink-0 space-y-1", !elder && "text-sm") : "sr-only"}>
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
      <div className="grid shrink-0 grid-cols-2 gap-4">
        <ClockButton elder={elder} size="lg" className="col-span-2" onClick={onDone}>
          {t("clock.done")}
        </ClockButton>
        <ClockButton
          elder={elder}
          variant="neutral"
          size="compact"
          className={elder ? "min-w-0 wrap-anywhere px-2 text-elder" : undefined}
          onClick={() => {
            undo();
            setHint(false);
          }}
          disabled={!hasStrokes}
        >
          {t("clock.undo")}
        </ClockButton>
        <ClockButton
          elder={elder}
          variant="neutral"
          size="compact"
          className={elder ? "min-w-0 wrap-anywhere px-2 text-elder" : undefined}
          onClick={() => {
            clear();
            setHint(false);
          }}
          disabled={!hasStrokes}
        >
          {t("clock.restartPhase")}
        </ClockButton>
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
        className="fixed inset-4 m-auto w-auto max-w-sm rounded-md border-2 border-control-line bg-paper p-4 text-ink shadow-overlay backdrop:bg-ink/40"
      >
        <p id={confirmTitleId} className={cn("font-semibold", elder ? "text-elder" : "text-lg")}>{t("clock.emptyConfirm")}</p>
        <div className={cn("mt-4 grid", elder ? "gap-4" : "grid-cols-2 gap-3")}>
          <ClockButton elder={elder} variant="neutral" size="compact" onClick={closeConfirmation}>
            {t("clock.emptyNo")}
          </ClockButton>
          <ClockButton
            elder={elder}
            size="compact"
            onClick={() => {
              closeConfirmation();
              advance();
            }}
          >
            {t("clock.emptyYes")}
          </ClockButton>
        </div>
      </dialog>
    </main>
  );
}
