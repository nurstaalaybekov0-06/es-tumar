import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { ContextMarks } from "./ContextMarks";
import { isExcluded } from "./sessionContext";
import { clockTone, TONE_CLASS } from "./levels";
import { clockTestsQuery } from "./useRecipientData";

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
  const tab = TABS.find((key) => key === params.get("tab")) ?? "clock";
  const [focused, setFocused] = useState<Tab>();
  const tablist = useRef<HTMLDivElement>(null);
  const id = useId();
  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, key: Tab) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const index = TABS.indexOf(key);
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : (index + offset + TABS.length) % TABS.length;
    event.preventDefault();
    tablist.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  }
  return (
    <section aria-labelledby="tests-title" className="flex flex-col gap-4">
      <h1 id="tests-title" className="sr-only">{t("family.tests.title")}</h1>
      <div ref={tablist} role="tablist" aria-label={t("family.tests.title")} className="flex flex-wrap gap-2"
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}>
        {TABS.map((key) => (
          <Button
            key={key} id={`${id}-tab-${key}`} role="tab" aria-controls={`${id}-panel-${key}`} aria-selected={tab === key}
            tabIndex={(focused ?? tab) === key ? 0 : -1}
            variant="neutral" size="compact" className="aria-selected:border-lake aria-selected:bg-lake-soft aria-selected:text-lake"
            onFocus={() => setFocused(key)} onKeyDown={(event) => moveFocus(event, key)}
            onClick={() => {
              if (tab === key) return;
              setParams((current) => {
                const next = new URLSearchParams(current);
                next.set("tab", key);
                return next;
              });
            }}
          >
            {t(`family.tests.tabs.${key}`)}
          </Button>
        ))}
      </div>
      {TABS.map((key) => (
        <div key={key} id={`${id}-panel-${key}`} role="tabpanel" aria-labelledby={`${id}-tab-${key}`} hidden={key !== tab} tabIndex={0}>
          {key === tab && (key === "clock" ? <ClockList /> : <GameTestList game={key} />)}
        </div>
      ))}
    </section>
  );
}

function ClockList() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const format = useDateFormat();
  const tests = useQuery(clockTestsQuery(rid));
  if (tests.isPending) return <LoadingState text={t("common.loading")} />;
  if (tests.isError) return <ErrorState message={t("family.tests.loadError")} actions={<Button onClick={() => void tests.refetch()}>{t("common.retry")}</Button>} />;
  if (tests.data.length === 0) return <EmptyState text={t("family.tests.none")} />;
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {tests.data.map((test) => {
        const excluded = isExcluded(test.context);
        return (
          <li key={test.id}>
            <Link to={`clock/${test.id}`} className={cn("flex items-center gap-4 rounded-md border border-line p-3 hover:border-ink", excluded ? "bg-sage" : "bg-paper")}>
              {test.thumbnail && <img src={test.thumbnail} alt="" width={80} height={80} loading="lazy" className="size-20 shrink-0 rounded-md border border-line" />}
              <span className="flex flex-col gap-1">
                <time dateTime={test.created_at} className="text-sm text-ink-muted">{format.format(new Date(test.created_at))}</time>
                <span className={cn("w-fit rounded-md px-2 text-lg font-semibold", excluded ? "bg-paper text-ink-muted" : TONE_CLASS[clockTone(test.level)])}>{t("family.tests.score", { total: test.total })}</span>
                {test.level && <span className="text-sm text-ink-muted">{t(`family.tests.level.${test.level}`)}</span>}
                <ContextMarks context={test.context} />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function GameTestList({ game }: { game: "orientation" | "recall" }) {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const format = useDateFormat();
  const results = useQuery({
    queryKey: ["games", rid, game],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/games", { params: { path: { rid }, query: { days: 365, game } }, signal });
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
        const wrong = Array.isArray(r.metrics.wrong) ? r.metrics.wrong.filter((item): item is string => typeof item === "string") : [];
        const score = r.metrics[game === "orientation" ? "score" : "hits"];
        return (
          <li key={r.id} className={cn("flex flex-col gap-1 py-3", isExcluded(r.context) && "text-ink-muted")}>
            <time dateTime={r.started_at} className="text-sm text-ink-muted">{format.format(new Date(r.started_at))}</time>
            <span className="font-semibold">
              {typeof score !== "number" ? t("family.tests.scoreUnavailable") : game === "orientation" ? t("family.tests.orientationScore", { score }) : t("family.tests.recallScore", { hits: score })}
            </span>
            {game === "orientation" && wrong.length > 0 && (
              <span className="text-sm">{t("family.tests.wrong", { list: wrong.map((item) => t(`family.tests.wrongItems.${item}`, { defaultValue: item })).join(", ") })}</span>
            )}
            <ContextMarks context={r.context} />
          </li>
        );
      })}
    </ul>
  );
}
