import type { Ref } from "react";
import { useTranslation } from "react-i18next";

import type { Language } from "@/i18n";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { cn } from "@/ui/cn";

import type { ClockScore } from "./api";
import { ClockInspector } from "./ClockInspector";
import { levelView, type LevelTone } from "./result";
import type { ClockInput } from "./types";

// Для когнитивных показателей красный не используем (ТЗ 6): зелёный / жёлтый / оранжевый.
const TONE: Record<LevelTone, string> = {
  ok: "bg-level-ok-bg text-level-ok-fg",
  attention: "bg-level-mild-bg text-level-mild-fg",
  concern: "bg-level-notable-bg text-level-notable-fg",
  neutral: "bg-sage text-ink",
};

// Маркер находки: что в порядке, что — лёгкая неточность, что — заметная ошибка, что — просто к сведению.
const MARK: Record<string, string> = {
  ok: "bg-primary",
  minor: "bg-apricot",
  major: "bg-level-notable-fg",
  info: "bg-line",
};

interface Props {
  input: ClockInput;
  result: ClockScore;
  lang?: Language;
  headingRef?: Ref<HTMLHeadingElement>;
  onAgain: () => void;
  onCreateAccount: () => void;
  devTools?: boolean;
}

function downloadJson(input: ClockInput): void {
  const blob = new Blob([JSON.stringify(input)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `clock-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Экран результата теста часов (ТЗ 7.1): балл, подбаллы, уровень, находки, рисунок, процесс, дисклеймер. */
export function ClockResult({ input, result, lang, headingRef, onAgain, onCreateAccount, devTools = false }: Props) {
  const { t } = useTranslation();
  const level = levelView(result);
  const p = result.process;
  const parts = [
    ["contour", result.contour],
    ["numbers", result.numbers],
    ["hands", result.hands],
  ] as const;

  // Телефон: балл → рисунок → находки → процесс → действия; десктоп: слева текст, справа рисунок и действия.
  return (
    <article
      className={cn(
        "grid gap-8 py-4 [grid-template-areas:'head'_'draw'_'find'_'proc'_'act']",
        "md:grid-cols-2 md:gap-x-6 md:[grid-template-areas:'head_draw'_'find_draw'_'proc_draw'_'._act'] md:[grid-template-rows:auto_auto_1fr_auto]",
        "lg:grid-cols-[minmax(0,1fr)_var(--container-result-drawing)] lg:gap-x-12 lg:py-8",
      )}
    >
      <header className="[grid-area:head]">
        <h1 ref={headingRef} tabIndex={-1} className="font-display text-2xl font-semibold sm:text-3xl">
          {t("guest.result.title")}
        </h1>
        <p className="mt-4 font-display text-display font-semibold" data-testid="clock-total">
          {t("guest.result.score", { total: result.total, max: result.max })}
        </p>
        <p lang={lang} className={cn("mt-4 rounded-md px-4 py-3 text-lg font-semibold", TONE[level.tone])} data-testid="clock-level">
          {level.text}
        </p>
        {level.note && <p lang={lang} className="mt-2 text-base text-ink-muted">{level.note}</p>}
        <dl className="mt-6 grid grid-cols-3 gap-2">
          {parts.map(([key, sub]) => (
            <div key={key} className="rounded-md border border-line bg-paper p-2 sm:p-3">
              <dt className="wrap-anywhere text-sm text-ink-muted">{t(`guest.result.${key}`)}</dt>
              <dd className="text-lg font-semibold lg:text-xl">{t("guest.result.subscore", { score: sub.score, max: sub.max })}</dd>
            </div>
          ))}
        </dl>
      </header>

      <Card className="self-start [grid-area:draw]">
        <h2 className="px-1 pb-2 text-lg font-semibold">{t("guest.result.drawing")}</h2>
        <ClockInspector input={input} detected={result.detected} />
      </Card>

      <section aria-labelledby="findings-title" className="[grid-area:find]">
        <h2 id="findings-title" className="text-xl font-semibold">
          {t("guest.result.findings")}
        </h2>
        {result.findings.length > 0 ? (
          <ul lang={lang} className="mt-3 flex flex-col gap-2">
            {result.findings.map((f, i) => (
              <li key={`${f.code}-${i}`} className="flex gap-3">
                <span aria-hidden="true" className={cn("mt-2.5 size-2.5 shrink-0 rounded-full", MARK[f.severity] ?? MARK.info)} />
                <span>{f.text}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-3 text-ink-muted">{t("guest.result.noFindings")}</p>}
      </section>

      <section aria-labelledby="process-title" className="[grid-area:proc]">
        <h2 id="process-title" className="text-xl font-semibold">
          {t("guest.result.process")}
        </h2>
        <ul className="mt-3 flex flex-col gap-1 text-ink-muted">
          {p.total_time_s !== null && <li>{t("guest.result.totalTime", { seconds: Math.round(p.total_time_s) })}</li>}
          <li>{t("guest.result.pauses", { count: p.long_pauses })}</li>
          <li>{t("guest.result.corrections", { count: p.undo_count + p.clear_count })}</li>
        </ul>
      </section>

      <div className="flex flex-col gap-3 self-start [grid-area:act]">
        <Button size="lg" block onClick={onCreateAccount}>
          {t("guest.result.createAccount")}
        </Button>
        <Button variant="quiet" onClick={onAgain}>
          {t("guest.result.again")}
        </Button>
        {devTools && (
          <Button variant="neutral" block onClick={() => downloadJson(input)}>
            {t("guest.result.downloadJson")}
          </Button>
        )}
        <p className="mt-2 text-sm text-ink-muted">{t("common.disclaimer")}</p>
      </div>
    </article>
  );
}
