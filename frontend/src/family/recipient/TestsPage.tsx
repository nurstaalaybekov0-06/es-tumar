import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { ContextMarks } from "./ContextMarks";
import { isExcluded } from "./sessionContext";
import { clockTone, TONE_CLASS } from "./levels";

const TABS = ["clock", "orientation", "recall"] as const;
type Tab = (typeof TABS)[number];

function useDateFormat() {
  const { i18n } = useTranslation();
  return new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long", year: "numeric" });
}

/** `/family/:rid/tests` — вкладки «Часы», «Ориентация», «Запоминание» (ТЗ 6.1). Исключённые из нормы — серым. */
export function TestsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get("tab") as Tab) ? (params.get("tab") as Tab) : "clock";
  return (
    <section aria-labelledby="tests-title" className="flex flex-col gap-4">
      <h1 id="tests-title" className="sr-only">{t("family.tests.title")}</h1>
      <div role="tablist" aria-label={t("family.tests.title")} className="flex flex-wrap gap-2">
        {TABS.map((key) => (
          <Button key={key} role="tab" aria-selected={tab === key} variant="neutral" size="compact" aria-pressed={tab === key} onClick={() => setParams({ tab: key }, { replace: true })}>
            {t(`family.tests.tabs.${key}`)}
          </Button>
        ))}
      </div>
      <div role="tabpanel">{tab === "clock" ? <ClockList /> : <GameTestList game={tab} />}</div>
    </section>
  );
}

function ClockList() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const format = useDateFormat();
  const tests = useQuery({
    queryKey: ["clock-tests", rid],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/clock-tests", { params: { path: { rid } } });
      if (error || !data) throw new Error("clock-tests");
      return data;
    },
  });
  if (tests.isPending) return <LoadingState text={t("common.loading")} />;
  if (tests.isError) return <ErrorState message={t("family.tests.loadError")} actions={<Button onClick={() => void tests.refetch()}>{t("common.retry")}</Button>} />;
  if (tests.data.length === 0) return <EmptyState text={t("family.tests.none")} />;
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {tests.data.map((test) => (
        <li key={test.id}>
          <Link to={`clock/${test.id}`} className={cn("flex items-center gap-4 rounded-md border border-line bg-paper p-3 hover:border-ink", isExcluded(test.context) && "opacity-60")}>
            {test.thumbnail && <img src={test.thumbnail} alt="" width={80} height={80} className="size-20 rounded-md border border-line" />}
            <span className="flex flex-col gap-1">
              <span className="text-sm text-ink-muted">{format.format(new Date(test.created_at))}</span>
              <span className={cn("w-fit rounded-md px-2 text-lg font-semibold", TONE_CLASS[clockTone(test.level)])}>{t("family.tests.score", { total: test.total })}</span>
              <ContextMarks context={test.context} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function GameTestList({ game }: { game: "orientation" | "recall" }) {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const format = useDateFormat();
  const results = useQuery({
    queryKey: ["games", rid, game],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/games", { params: { path: { rid }, query: { days: 365, game } } });
      if (error || !data) throw new Error("games");
      return data;
    },
  });
  if (results.isPending) return <LoadingState text={t("common.loading")} />;
  if (results.isError) return <ErrorState message={t("family.tests.loadError")} actions={<Button onClick={() => void results.refetch()}>{t("common.retry")}</Button>} />;
  if (results.data.length === 0) return <EmptyState text={t("family.tests.none")} />;
  return (
    <ul className="divide-y divide-line rounded-md border border-line bg-paper px-4">
      {results.data.map((r) => {
        const m = r.metrics as { score?: number; wrong?: string[]; hits?: number };
        return (
          <li key={r.id} className={cn("flex flex-col gap-1 py-3", isExcluded(r.context) && "opacity-60")}>
            <span className="text-sm text-ink-muted">{format.format(new Date(r.started_at))}</span>
            <span className="font-semibold">
              {game === "orientation" ? t("family.tests.orientationScore", { score: m.score ?? 0 }) : t("family.tests.recallScore", { hits: m.hits ?? 0 })}
            </span>
            {game === "orientation" && m.wrong && m.wrong.length > 0 && (
              <span className="text-sm">{t("family.tests.wrong", { list: m.wrong.map((w) => t(`family.tests.wrongItems.${w}`)).join(", ") })}</span>
            )}
            <ContextMarks context={r.context} />
          </li>
        );
      })}
    </ul>
  );
}
