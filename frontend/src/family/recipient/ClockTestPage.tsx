import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";

import { api } from "@/api/client";
import type { Detected } from "@/features/clock/ClockOverlay";
import { ClockInspector } from "@/features/clock/ClockInspector";
import type { ClockInput } from "@/features/clock/types";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { ErrorState, LoadingState } from "@/ui/states";

import { ContextMarks } from "./ContextMarks";
import { clockTone, TONE_CLASS } from "./levels";

const METRICS = ["total_time_s", "contour_time_s", "numbers_time_s", "hands_time_s", "latency_hands_s"] as const;

/** `/family/:rid/tests/clock/:id` — рисунок со слоями и повтором, находки, метрики процесса (ТЗ 6.1, 8.1.9–8.1.10). */
export function ClockTestPage() {
  const { t, i18n } = useTranslation();
  const { rid = "", id = "" } = useParams();
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const test = useQuery({
    queryKey: ["clock-test", id, lang],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/clock-tests/{test_id}", { params: { path: { test_id: id }, query: { lang } } });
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
  const date = new Intl.DateTimeFormat(lang === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long", year: "numeric" }).format(new Date(d.created_at));
  return (
    <div className="flex flex-col gap-6">
      {back}
      <header className="flex flex-col gap-2">
        <p className="text-ink-muted">{date}</p>
        <h1 className="font-display text-2xl font-semibold sm:text-3xl">
          <span className={cn("rounded-md px-2", TONE_CLASS[clockTone(d.level)])}>{t("family.tests.score", { total: d.total })}</span>
        </h1>
        <p>{d.level_text}</p>
        {d.education_note && <p className="text-ink-muted">{d.education_note}</p>}
        <ContextMarks context={d.context} />
      </header>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="drawing-title" className="flex flex-col gap-3">
          <h2 id="drawing-title" className="text-lg font-semibold">{t("family.tests.drawing")}</h2>
          <ClockInspector input={d.raw as unknown as ClockInput} detected={d.detected as Detected} />
        </section>
        <div className="flex flex-col gap-6">
          <section aria-labelledby="findings-title">
            <h2 id="findings-title" className="text-lg font-semibold">{t("family.tests.findings")}</h2>
            <ul className="mt-2 flex flex-col gap-1">
              {d.findings.map((f, i) => (
                <li key={`${f.code}-${i}`} className="flex gap-2">
                  <span aria-hidden="true" className={cn("mt-2 size-2.5 shrink-0 rounded-full", f.severity === "ok" ? "bg-primary" : f.severity === "info" ? "bg-lake" : "bg-apricot")} />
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
                      <td className="py-2 text-right font-semibold tabular-nums">{value == null ? "—" : Math.round(value)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </div>
  );
}
