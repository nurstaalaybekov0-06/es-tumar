import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { ClockResult } from "@/features/clock/ClockResult";
import { ClockTestFlow } from "@/features/clock/ClockTestFlow";
import { GUEST_EDUCATION } from "@/features/clock/result";
import { scoreGuestClock, type ClockScore } from "@/features/clock/api";
import type { ClockInput } from "@/features/clock/types";
import { isLanguage, type Language } from "@/i18n";
import { playPhrase, stopSpeech } from "@/lib/voice";
import { Button } from "@/ui/Button";
import { ErrorState, LoadingState } from "@/ui/states";

import { PublicLayout } from "./PublicLayout";

/** Гостевой результат хранится только в sessionStorage (ТЗ 7.1) — на сервере не сохраняется. */
export const GUEST_RESULT_KEY = "es.guestClockResult";

interface Saved {
  input: ClockInput;
  result: ClockScore;
  lang?: Language;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSubscore(value: unknown): boolean {
  return isRecord(value) && Number.isFinite(value.score) && Number.isFinite(value.max);
}

// Проверяем поля, которые экран читает из ответа или из сохранённого результата.
function isClockScore(value: unknown): value is ClockScore {
  if (!isRecord(value) || !isRecord(value.process)) return false;
  const { process, findings } = value;
  return (
    isSubscore({ score: value.total, max: value.max }) &&
    [value.contour, value.numbers, value.hands].every(isSubscore) &&
    (value.level === null || value.level === "ok" || value.level === "attention" || value.level === "concern") &&
    typeof value.level_text === "string" &&
    (value.education_note == null || typeof value.education_note === "string") &&
    Array.isArray(findings) &&
    findings.every((finding: unknown) =>
      isRecord(finding) && typeof finding.text === "string" &&
      typeof finding.code === "string" && typeof finding.severity === "string"
    ) &&
    (process.total_time_s === null || Number.isFinite(process.total_time_s)) &&
    [process.long_pauses, process.undo_count, process.clear_count].every(Number.isFinite)
  );
}

function isStoredDrawing(value: unknown): value is ClockInput {
  return (
    isRecord(value) && isRecord(value.canvas) &&
    Number.isFinite(value.canvas.width) && Number.isFinite(value.canvas.height) &&
    Array.isArray(value.strokes) &&
    value.strokes.every((stroke: unknown) =>
      isRecord(stroke) && Array.isArray(stroke.points) &&
      stroke.points.every((point: unknown) => Array.isArray(point) && point.length === 4 && point.every(Number.isFinite))
    )
  );
}

function loadSaved(): Saved | null {
  try {
    const raw = sessionStorage.getItem(GUEST_RESULT_KEY);
    if (!raw) return null;
    const saved: unknown = JSON.parse(raw);
    if (isRecord(saved) && isStoredDrawing(saved.input) && isClockScore(saved.result)) {
      return { input: saved.input, result: saved.result, lang: isLanguage(saved.lang) ? saved.lang : undefined };
    }
  } catch {
    return null;
  }
  return null;
}

function save(value: Saved | null): void {
  try {
    if (value) sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(GUEST_RESULT_KEY);
  } catch {
    // приватный режим — результат просто не переживёт перезагрузку
  }
}

type ErrorKey = "rateLimited" | "unavailable" | "network" | "invalid" | "tooLarge";

type Step =
  | { kind: "intro" }
  | { kind: "education" }
  | { kind: "drawing"; years: number | null }
  | { kind: "analyzing" }
  | { kind: "error"; key: ErrorKey; input: ClockInput; years: number | null }
  | { kind: "result"; saved: Saved };

/** Страница `/test` (ТЗ 7.1): вступление → образование → тест часов → «Анализирую рисунок…» → результат. */
export function GuestTest() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const lang = isLanguage(i18n.language) ? i18n.language : "ru";
  const request = useRef<AbortController | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>(() => {
    const saved = loadSaved();
    return saved ? { kind: "result", saved } : { kind: "intro" };
  });

  useLayoutEffect(() => {
    headingRef.current?.focus();
  }, [step.kind]);

  useLayoutEffect(() => () => {
    request.current?.abort();
    stopSpeech();
  }, []);

  const submit = async (input: ClockInput, years: number | null) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStep({ kind: "analyzing" });
    let key: ErrorKey;
    try {
      const { data, response } = await scoreGuestClock(input, lang, years, controller.signal);
      if (controller.signal.aborted) return;
      if (response.ok && isClockScore(data)) {
        const saved = { input, result: data, lang };
        save(saved);
        setStep({ kind: "result", saved });
        return;
      }
      if (response.status === 429) key = "rateLimited";
      else if (response.status === 413) key = "tooLarge";
      else if (response.ok || response.status >= 500) key = "unavailable";
      else key = "invalid";
    } catch (error) {
      key = error instanceof SyntaxError ? "unavailable" : "network";
    } finally {
      request.current = null;
    }
    if (!controller.signal.aborted) setStep({ kind: "error", key, input, years });
  };

  switch (step.kind) {
    case "intro":
      return (
        <PublicLayout>
          <section className="flex max-w-prose flex-col gap-6 py-6">
            <h1 ref={headingRef} tabIndex={-1} className="font-display text-3xl font-semibold">{t("guest.title")}</h1>
            <p className="text-lg">{t("guest.intro")}</p>
            <p className="rounded-md border-l-4 border-lake bg-lake-soft px-4 py-3">{t("guest.notDiagnosis")}</p>
            <Button size="lg" className="self-start max-sm:w-full sm:min-w-64" onClick={() => setStep({ kind: "education" })}>
              {t("guest.start")}
            </Button>
          </section>
        </PublicLayout>
      );
    case "education":
      return (
        <PublicLayout>
          <section className="flex max-w-xl flex-col gap-4 py-6">
            <h1 ref={headingRef} tabIndex={-1} className="font-display text-3xl font-semibold">{t("guest.educationQuestion")}</h1>
            <p className="text-ink-muted">{t("guest.educationHint")}</p>
            <div className="mt-2 flex flex-col gap-3">
              {GUEST_EDUCATION.map(({ key, years }) => (
                <Button
                  key={key}
                  size="lg"
                  variant="neutral"
                  block
                  className="justify-start text-left"
                  onClick={() => {
                    setStep({ kind: "drawing", years });
                    void playPhrase("clock_contour", t("clock.contour"), lang);
                  }}
                >
                  {t(`guest.education.${key}`)}
                </Button>
              ))}
            </div>
          </section>
        </PublicLayout>
      );
    case "drawing":
      return <ClockTestFlow onComplete={(input) => void submit(input, step.years)} />;
    case "analyzing":
      return (
        <PublicLayout>
          <LoadingState
            text={t("guest.analyzing")}
            hint={t("guest.analyzingHint")}
            headingRef={headingRef}
            className="mt-6 max-w-xl"
          />
        </PublicLayout>
      );
    case "error":
      return (
        <PublicLayout>
          <section className="max-w-xl py-6">
            <h1 ref={headingRef} tabIndex={-1} className="mb-6 font-display text-3xl font-semibold">{t("guest.title")}</h1>
            <ErrorState
              message={t(`guest.errors.${step.key}`)}
              actions={
                <>
                  <Button className="max-sm:w-full" onClick={() => void submit(step.input, step.years)}>{t("guest.retry")}</Button>
                  <Button variant="quiet" onClick={() => setStep({ kind: "intro" })}>
                    {t("guest.result.again")}
                  </Button>
                </>
              }
            />
          </section>
        </PublicLayout>
      );
    case "result":
      return (
        <PublicLayout wide showDisclaimer={false}>
          <ClockResult
            input={step.saved.input}
            result={step.saved.result}
            lang={step.saved.lang}
            headingRef={headingRef}
            devTools={import.meta.env.VITE_DEV_TOOLS === "true"}
            onAgain={() => {
              save(null);
              setStep({ kind: "intro" });
            }}
            onCreateAccount={() => void navigate("/auth/register")}
          />
        </PublicLayout>
      );
  }
}
