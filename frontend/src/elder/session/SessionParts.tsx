import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { ElderLayout } from "../ElderLayout";
import { BigButton } from "../ui/BigButton";

/** Точки прогресса сессии (ТЗ 8.5): пройденные — закрашены, текущая — с обводкой. */
export function ProgressDots({ steps, current }: { steps: readonly string[]; current: string }) {
  const { t } = useTranslation();
  const index = steps.indexOf(current);
  return (
    <div className={cn("flex items-center justify-center gap-3", index < 0 && "sr-only")}>
      <p role="status" className="sr-only">{index >= 0 && t("session.progress", { n: index + 1, total: steps.length })}</p>
      {index >= 0 && steps.map((step, i) => (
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

export function SessionFinish({ close, thanks }: { close: () => Promise<void>; thanks: string }) {
  const [status, setStatus] = useState<"saving" | "saved" | "error">("saving");
  useEffect(() => {
    let current = true;
    void close().then(
      () => { if (current) setStatus("saved"); },
      () => { if (current) setStatus("error"); },
    );
    return () => { current = false; };
  }, [close]);
  const retry = () => {
    setStatus("saving");
    void close().then(() => setStatus("saved"), () => setStatus("error"));
  };
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [status]);
  if (status === "error") return <SessionError onRetry={retry} />;
  return (
    <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">
      {status === "saved" ? thanks : t("session.saving")}
    </h1>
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

export function SessionError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  const retry = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    retry.current?.focus();
  }, []);
  return (
    <section className="flex flex-col gap-4">
      <p role="alert" className="text-elder-lg">{t("elder.error")}</p>
      <BigButton ref={retry} onClick={onRetry}>{t("elder.retry")}</BigButton>
    </section>
  );
}
