import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { ClockResult } from "@/features/clock/ClockResult";
import { ClockTestFlow } from "@/features/clock/ClockTestFlow";
import { GUEST_EDUCATION } from "@/features/clock/result";
import { scoreGuestClock, type ClockScore } from "@/features/clock/api";
import type { ClockInput } from "@/features/clock/types";
import { isLanguage } from "@/i18n";
import { Button } from "@/ui/Button";
import { ErrorState, LoadingState } from "@/ui/states";

import { PublicLayout } from "./PublicLayout";

/** Гостевой результат хранится только в sessionStorage (ТЗ 7.1) — на сервере не сохраняется. */
export const GUEST_RESULT_KEY = "es.guestClockResult";

interface Saved {
  input: ClockInput;
  result: ClockScore;
}

function loadSaved(): Saved | null {
  try {
    const raw = sessionStorage.getItem(GUEST_RESULT_KEY);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

function save(value: Saved | null): void {
  try {
    if (value) sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(GUEST_RESULT_KEY);
  } catch {
    // приватный режим — результат просто не переживёт перезагрузку
  }
}

type Step =
  | { kind: "intro" }
  | { kind: "education" }
  | { kind: "drawing"; years: number | null }
  | { kind: "analyzing" }
  | { kind: "error"; message: string; input: ClockInput; years: number | null }
  | { kind: "result"; saved: Saved };

/** Страница `/test` (ТЗ 7.1): вступление → образование → тест часов → «Анализирую рисунок…» → результат. */
export function GuestTest() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(() => {
    const saved = loadSaved();
    return saved ? { kind: "result", saved } : { kind: "intro" };
  });

  const submit = async (input: ClockInput, years: number | null) => {
    setStep({ kind: "analyzing" });
    const lang = isLanguage(i18n.language) ? i18n.language : "ru";
    try {
      const { data, response } = await scoreGuestClock(input, lang, years);
      if (data) {
        const saved = { input, result: data };
        save(saved);
        setStep({ kind: "result", saved });
        return;
      }
      const key =
        response.status === 429 ? "rateLimited" : response.status === 503 ? "unavailable" : "invalid";
      setStep({ kind: "error", message: t(`guest.errors.${key}`), input, years });
    } catch {
      setStep({ kind: "error", message: t("guest.errors.network"), input, years });
    }
  };

  switch (step.kind) {
    case "intro":
      return (
        <PublicLayout>
          <section className="flex max-w-prose flex-col gap-6 py-6">
            <h1 className="font-display text-3xl font-semibold">{t("guest.title")}</h1>
            <p className="text-lg">{t("guest.intro")}</p>
            <p className="rounded-md border-l-4 border-lake bg-lake-soft px-4 py-3">{t("guest.notDiagnosis")}</p>
            <Button size="lg" block className="sm:w-auto sm:min-w-64" onClick={() => setStep({ kind: "education" })}>
              {t("guest.start")}
            </Button>
          </section>
        </PublicLayout>
      );
    case "education":
      return (
        <PublicLayout>
          <section className="flex max-w-xl flex-col gap-4 py-6">
            <h1 className="font-display text-3xl font-semibold">{t("guest.educationQuestion")}</h1>
            <p className="text-ink-muted">{t("guest.educationHint")}</p>
            <div className="mt-2 flex flex-col gap-3">
              {GUEST_EDUCATION.map(({ key, years }) => (
                <Button key={key} size="lg" variant="neutral" block className="justify-start text-left" onClick={() => setStep({ kind: "drawing", years })}>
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
          <LoadingState text={t("guest.analyzing")} className="py-24 text-xl" />
        </PublicLayout>
      );
    case "error":
      return (
        <PublicLayout>
          <section className="max-w-xl py-10">
            <ErrorState
              message={step.message}
              actions={
                <>
                  <Button onClick={() => void submit(step.input, step.years)}>{t("guest.retry")}</Button>
                  <Button variant="neutral" onClick={() => setStep({ kind: "intro" })}>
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
