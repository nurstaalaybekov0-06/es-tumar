import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { ClockInspector } from "@/features/clock/ClockInspector";
import type { ClockInput } from "@/features/clock/types";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { ErrorState, LoadingState } from "@/ui/states";

import { ContextMarks } from "./ContextMarks";
import { clockTone, TONE_CLASS } from "./levels";
import { isExcluded } from "./sessionContext";
import { clockTestsQuery } from "./useRecipientData";

const GameChart = lazy(() => import("./GameChart"));
const METRICS = ["total_time_s", "contour_time_s", "numbers_time_s", "hands_time_s", "latency_hands_s", "think_ratio", "long_pauses", "undo_count", "clear_count", "stroke_count", "anchoring", "digit_order"] as const;

function formatMetric(value: Schemas["ProcessOut"][typeof METRICS[number]], format: Intl.NumberFormat, t: ReturnType<typeof useTranslation>["t"]) {
  if (value == null) return "—";
  if (typeof value === "boolean") return t(value ? "family.tests.metricYes" : "family.tests.metricNo");
  if (Array.isArray(value)) return value.join(", ") || "—";
  return format.format(value);
}

function ClockHistory({ rid, id }: { rid: string; id: string }) {
  const { t, i18n } = useTranslation();
  const list = useQuery(clockTestsQuery(rid));
  if (list.isPending) return <LoadingState text={t("common.loading")} />;
  if (list.isLoadingError) return <ErrorState message={t("family.tests.loadError")} actions={<Button onClick={() => void list.refetch()}>{t("common.retry")}</Button>} />;
  if (!list.data.length) return null;
  const date = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { dateStyle: "long" });
  const points = [...list.data].reverse().map((test) => {
    const excluded = isExcluded(test.context);
    return { day: Date.parse(test.created_at), value: excluded ? null : test.total, excluded: excluded ? test.total : null };
  });
  return (
    <>
      <Suspense fallback={<div className="h-48 rounded-md bg-sage" />}>
        <GameChart points={points} range={[0, 10]} integer hasExcluded={points.some((point) => point.excluded != null)} name={t("family.tests.history")} />
      </Suspense>
      <ul className="flex flex-wrap gap-2 text-sm">
        {list.data.map((test) => (
          <li key={test.id}>
            <Link to={`/family/${rid}/tests/clock/${test.id}`} aria-current={test.id === id ? "page" : undefined}
              className={cn("flex min-h-control-small items-center rounded-full border px-3 hover:bg-sage", isExcluded(test.context) ? "border-control-line text-ink-muted" : "border-lake text-lake")}>
              {date.format(new Date(test.created_at))} · {t("family.tests.score", { total: test.total })}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** `/family/:rid/tests/clock/:id` — рисунок со слоями и повтором, находки, метрики процесса (ТЗ 6.1, 8.1.9–8.1.10). */
export function ClockTestPage() {
  const { t, i18n } = useTranslation();
  const { rid = "", id = "" } = useParams();
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const test = useQuery({
    queryKey: ["clock-test", id, lang],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/clock-tests/{test_id}", { params: { path: { test_id: id }, query: { lang } }, signal });
      if (error || !data) throw new Error("clock-test");
      return data;
    },
  });
  const back = (
    <Link to={`/family/${rid}/tests`} className="w-fit rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
      ← {t("family.tests.back")}
    </Link>
  );
  if (test.isPending) return <LoadingState text={t("common.loading")} />;
  if (test.isError) return <div className="flex flex-col gap-4">{back}<ErrorState message={t("family.tests.loadError")} actions={<Button onClick={() => void test.refetch()}>{t("common.retry")}</Button>} /></div>;
  const d = test.data;
  const locale = lang === "ky" ? "ky-KG" : "ru-RU";
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(new Date(d.created_at));
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  const excluded = isExcluded(d.context);
  const raw = d.raw as Partial<ClockInput>;
  return (
    <div className="flex flex-col gap-6">
      {back}
      <header className="flex flex-col gap-2">
        <p className="text-ink-muted"><time dateTime={d.created_at}>{date}</time></p>
        <h1 className="font-display text-2xl font-semibold sm:text-3xl">
          <span className={cn("rounded-md px-2", excluded ? "bg-paper text-ink-muted" : TONE_CLASS[clockTone(d.level)])}>{t("family.tests.score", { total: d.total })}</span>
        </h1>
        <p>{d.level_text}</p>
        {d.education_note && <p className="text-ink-muted">{d.education_note}</p>}
        <ContextMarks context={d.context} />
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="drawing-title" className="flex flex-col gap-3">
          <h2 id="drawing-title" className="text-lg font-semibold">{t("family.tests.drawing")}</h2>
          {raw.canvas && Array.isArray(raw.strokes) ? (
            <ClockInspector key={id} input={raw as ClockInput} detected={d.detected} />
          ) : <p className="text-ink-muted">{t("family.tests.drawingUnavailable")}</p>}
        </section>
        <div className="flex flex-col gap-6">
          <section aria-labelledby="findings-title">
            <h2 id="findings-title" className="text-lg font-semibold">{t("family.tests.findings")}</h2>
            <ul className="mt-2 flex flex-col gap-1">
              {d.findings.map((f, i) => (
                <li key={`${f.code}-${i}`} className="flex gap-2">
                  <span aria-hidden="true" className={cn("mt-2 size-2.5 shrink-0 rounded-full", excluded ? "bg-ink-muted" : f.severity === "ok" ? "bg-primary" : f.severity === "info" ? "bg-lake" : "bg-apricot")} />
                  {f.text}
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="process-title">
            <h2 id="process-title" className="text-lg font-semibold">{t("family.tests.process")}</h2>
            <table className="mt-2 w-full max-w-md text-left">
              <tbody>
                {METRICS.map((key) => {
                  const value = d.process[key];
                  return (
                    <tr key={key} className="border-b border-line">
                      <th scope="row" className="py-2 font-normal text-ink-muted">{t(`family.tests.metrics.${key}`)}</th>
                      <td className="py-2 ps-3 text-right font-semibold tabular-nums">{formatMetric(value, key === "think_ratio" ? percent : number, t)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>
      </div>
      <section className="flex min-w-0 flex-col gap-3 rounded-md border border-line bg-paper p-4 sm:p-5" aria-labelledby="clock-history-title">
        <h2 id="clock-history-title" className="text-lg font-semibold">{t("family.tests.history")}</h2>
        <ClockHistory rid={rid} id={id} />
      </section>
    </div>
  );
}
