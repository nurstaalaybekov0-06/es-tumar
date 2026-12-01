import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { ElderLayout } from "../ElderLayout";
import { BigButton } from "../ui/BigButton";

/** Точки прогресса сессии (ТЗ 8.5): пройденные — закрашены, текущая — с обводкой. */
export function ProgressDots({ steps, current }: { steps: readonly string[]; current: string }) {
  const { t } = useTranslation();
  const index = steps.indexOf(current);
  if (index < 0) return null;
  return (
    <div className="flex items-center justify-center gap-3">
      <p className="sr-only">{t("session.progress", { n: index + 1, total: steps.length })}</p>
      {steps.map((step, i) => (
        <span
          key={step}
          aria-hidden="true"
          data-testid="progress-dot"
          data-state={i < index ? "done" : i === index ? "current" : "todo"}
          className={cn(
            "size-4 rounded-full border-2 border-primary",
            i < index && "bg-primary",
            i === index && "size-5 bg-primary-soft",
          )}
        />
      ))}
    </div>
  );
}

/** «Под присмотром» сессии и тесты отключены (ТЗ 8.16.2). */
export function SessionUnavailable() {
  const { t } = useTranslation();
  return (
    <ElderLayout>
      <p className="text-elder-lg">{t("session.unavailable")}</p>
    </ElderLayout>
  );
}

export function StartError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4">
      <p role="alert" className="text-elder-lg">{t("elder.error")}</p>
      <BigButton onClick={onRetry}>{t("elder.retry")}</BigButton>
    </section>
  );
}
