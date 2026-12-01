import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { useRecipient } from "../recipient/useRecipient";
import { useOverview } from "../recipient/useRecipientData";
import { JOURNAL_KINDS, useMe, useQuestionnaires, type JournalKind } from "./api";
import { IadlForm } from "./IadlForm";
import { IqcodeForm } from "./IqcodeForm";
import { JournalQuickAdd } from "./JournalQuickAdd";

const IqcodeChart = lazy(() => import("./IqcodeChart"));
const TABS = ["iqcode", "iadl", "journal"] as const;
type Tab = (typeof TABS)[number];

function useDate() {
  const { i18n } = useTranslation();
  return new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long", year: "numeric" });
}

/** `/family/:rid/observations` — опросник, повседневные дела, дневник (ТЗ 6.1, 8.15). */
export function ObservationsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get("tab") as Tab) ? (params.get("tab") as Tab) : "iqcode";
  return (
    <section aria-labelledby="obs-title" className="flex flex-col gap-4">
      <h1 id="obs-title" className="sr-only">{t("family.tabs.observations")}</h1>
      <div role="tablist" aria-label={t("family.tabs.observations")} className="flex flex-wrap gap-2">
        {TABS.map((key) => (
          <Button key={key} role="tab" aria-selected={tab === key} aria-pressed={tab === key} variant="neutral" size="compact" onClick={() => setParams({ tab: key }, { replace: true })}>
            {t(`family.observations.tabs.${key}`)}
          </Button>
        ))}
      </div>
      <div role="tabpanel">{tab === "iqcode" ? <IqcodeTab /> : tab === "iadl" ? <IadlTab /> : <JournalTab />}</div>
    </section>
  );
}

function IqcodeTab() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  const me = useMe();
  const list = useQuestionnaires(rid, "iqcode16");
  const [filling, setFilling] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const format = useDate();
  const name = recipient.data?.display_name ?? "";

  if (filling) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iqcodeTitle")}</h2>
        <IqcodeForm rid={rid} name={name} onDone={(id) => { setFilling(false); setOpenId(id); }} onCancel={() => setFilling(false)} />
      </div>
    );
  }
  const valid = (list.data ?? []).filter((q) => q.valid && q.score != null).slice().reverse();
  const points = valid.map((q) => ({
    day: q.created_at,
    mine: q.answered_by === me.data?.id ? q.score : null,
    other: q.answered_by !== me.data?.id ? q.score : null,
  }));
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iqcodeTitle")}</h2>
        <p className="max-w-prose text-ink-muted">{t("family.observations.iqcodeLead")}</p>
        <Button size="lg" className="self-start max-sm:w-full" onClick={() => setFilling(true)}>{t("family.observations.fill")}</Button>
      </div>
      {list.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : list.isError ? (
        <ErrorState message={t("family.observations.loadError")} actions={<Button onClick={() => void list.refetch()}>{t("common.retry")}</Button>} />
      ) : list.data.length === 0 ? (
        <EmptyState text={t("family.observations.none")} />
      ) : (
        <>
          {points.length > 0 && (
            <section aria-labelledby="iq-chart" className="flex flex-col gap-2 rounded-md border border-line bg-paper p-4">
              <h3 id="iq-chart" className="font-semibold">{t("family.observations.chartTitle")}</h3>
              <Suspense fallback={<div className="h-56 rounded-md bg-sage" />}>
                <IqcodeChart points={points} you={t("family.observations.byYou")} other={t("family.observations.byOther")} />
              </Suspense>
              <p className="text-sm text-ink-muted">{t("family.observations.chartHint")}</p>
            </section>
          )}
          <section aria-labelledby="iq-history">
            <h3 id="iq-history" className="font-semibold">{t("family.observations.history")}</h3>
            <ul className="mt-2 divide-y divide-line rounded-md border border-line bg-paper px-4">
              {list.data.map((q) => (
                <li key={q.id} className="py-3">
                  <button type="button" aria-expanded={openId === q.id} onClick={() => setOpenId(openId === q.id ? null : q.id)} className="flex w-full flex-wrap items-baseline justify-between gap-2 rounded-sm text-left">
                    <span>
                      <span className="font-semibold">{format.format(new Date(q.created_at))}</span>
                      <span className="text-ink-muted"> · {q.answered_by === me.data?.id ? t("family.observations.byYou") : (q.answered_by_name ?? t("family.observations.byOther"))}</span>
                    </span>
                    <span className={cn(q.flags.includes("iqcode_threshold") && "font-semibold text-level-notable-fg")}>
                      {q.valid && q.score != null ? t("family.observations.score", { score: q.score.toFixed(2).replace(".", ",") }) : t("family.observations.invalid")}
                    </span>
                  </button>
                  {openId === q.id && <QuestionnaireDetail id={q.id} />}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

function QuestionnaireDetail({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const detail = useQuery({
    queryKey: ["questionnaire", id, lang],
    queryFn: async (): Promise<Schemas["QuestionnaireDetail"]> => {
      const { data, error } = await api.GET("/api/questionnaires/{qid}", { params: { path: { qid: id }, query: { lang } } });
      if (error || !data) throw new Error("questionnaire");
      return data;
    },
  });
  const failed = detail.isError;
  const data = detail.data;
  if (failed) return <ErrorState className="mt-2" message={t("family.observations.loadError")} />;
  if (!data) return <p className="mt-2 text-ink-muted">{t("common.loading")}</p>;
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p className="font-semibold">{data.summary}</p>
      {data.notes.map((n) => <p key={n}>{n}</p>)}
      {data.worse.length > 0 && (
        <>
          <p className="font-semibold">{t("family.observations.worse")}:</p>
          <ul className="list-disc pl-6">{data.worse.map((w) => <li key={w}>{w}</li>)}</ul>
        </>
      )}
    </div>
  );
}

function IadlTab() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const list = useQuestionnaires(rid, "iadl8");
  const overview = useOverview(rid, i18n.language, true);
  const [filling, setFilling] = useState(false);
  const format = useDate();
  if (filling) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iadlTitle")}</h2>
        <IadlForm rid={rid} adherence30={overview.data?.medication.adherence_30d} onDone={() => setFilling(false)} onCancel={() => setFilling(false)} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iadlTitle")}</h2>
        <p className="max-w-prose text-ink-muted">{t("family.observations.iadlLead")}</p>
        <Button size="lg" className="self-start max-sm:w-full" onClick={() => setFilling(true)}>{t("family.observations.iadlFill")}</Button>
      </div>
      {list.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : list.isError ? (
        <ErrorState message={t("family.observations.loadError")} actions={<Button onClick={() => void list.refetch()}>{t("common.retry")}</Button>} />
      ) : list.data.length === 0 ? (
        <EmptyState text={t("family.observations.iadlNone")} />
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line bg-paper px-4">
          {list.data.map((q) => {
            const lost = q.flags.filter((f) => f.startsWith("iadl_loss:")).map((f) => t(`family.observations.areas.${f.split(":")[1]}`).toLowerCase());
            return (
              <li key={q.id} className="flex flex-col gap-1 py-3">
                <span className="font-semibold">{format.format(new Date(q.created_at))}</span>
                <span>{t("family.observations.iadlCount", { count: q.score ?? 0 })}</span>
                {lost.length > 0 && <span className="font-semibold text-level-notable-fg">{t("family.observations.lost", { areas: lost.join(", ") })}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function JournalTab() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<JournalKind | "">("");
  const feed = useInfiniteQuery({
    queryKey: ["journal", rid, kind || "all"],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/journal", {
        params: { path: { rid }, query: { kind: kind || undefined, limit: 20, before: pageParam } },
      });
      if (error || !data) throw new Error("journal");
      return data;
    },
    getNextPageParam: (last) => last.next_before ?? undefined,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE("/api/journal/{entry_id}", { params: { path: { entry_id: id } } });
      if (error) throw new Error("delete");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["journal", rid] }),
  });
  const counts = feed.data?.pages[0]?.counts_30d ?? {};
  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  const time = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.journalTitle")}</h2>
        <p className="max-w-prose text-ink-muted">{t("family.observations.journalLead")}</p>
        <JournalQuickAdd rid={rid} full />
      </div>
      <section aria-labelledby="journal-counts" className="rounded-md border border-line bg-paper p-4">
        <h3 id="journal-counts" className="font-semibold">{t("family.observations.counts")}</h3>
        <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {JOURNAL_KINDS.filter((k) => (counts[k] ?? 0) > 0).map((k) => (
            <li key={k} className="flex justify-between gap-3"><span>{t(`family.observations.kinds.${k}`)}</span><span className="font-semibold tabular-nums">{counts[k]}</span></li>
          ))}
        </ul>
        {JOURNAL_KINDS.every((k) => !(counts[k] ?? 0)) && <p className="text-ink-muted">{t("family.observations.empty")}</p>}
      </section>
      <label className="flex max-w-sm flex-col gap-1.5">
        <span className="font-semibold">{t("family.observations.filter")}</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as JournalKind | "")} className="min-h-control rounded-md border-2 border-control-line bg-paper px-3">
          <option value="">{t("family.observations.all")}</option>
          {JOURNAL_KINDS.map((k) => <option key={k} value={k}>{t(`family.observations.kinds.${k}`)}</option>)}
        </select>
      </label>
      {feed.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : feed.isError ? (
        <ErrorState message={t("family.observations.loadError")} actions={<Button onClick={() => void feed.refetch()}>{t("common.retry")}</Button>} />
      ) : items.length === 0 ? (
        <EmptyState text={t("family.observations.empty")} />
      ) : (
        <>
          <ul className="divide-y divide-line rounded-md border border-line bg-paper px-4">
            {items.map((e) => (
              <li key={e.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="font-semibold">{t(`family.observations.kinds.${e.kind}`)}</p>
                  <p className="text-sm text-ink-muted">{time.format(new Date(e.occurred_at))}{e.author_name ? ` · ${t("family.observations.by", { name: e.author_name })}` : ""}</p>
                  {e.note && <p className="mt-1 max-w-prose">{e.note}</p>}
                </div>
                {e.can_delete && (
                  <Button variant="quiet" className="-mx-2 self-start" disabled={remove.isPending} onClick={() => { if (window.confirm(t("family.observations.deleteConfirm"))) remove.mutate(e.id); }}>
                    {t("family.observations.delete")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {feed.hasNextPage && (
            <Button variant="secondary" className="self-start" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>{t("family.observations.more")}</Button>
          )}
        </>
      )}
    </div>
  );
}
