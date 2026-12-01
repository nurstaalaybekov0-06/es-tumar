import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { meQuery } from "@/family/queries";
import { useRecipient } from "@/family/recipient/useRecipient";
import { overviewKey, useOverview } from "@/family/recipient/useRecipientData";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { JOURNAL_KINDS, signalsKey, useQuestionnaires, type JournalKind } from "./api";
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
  const { rid = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((key) => key === params.get("tab")) ?? "iqcode";
  const [focused, setFocused] = useState<Tab>();
  const tablist = useRef<HTMLDivElement>(null);
  const id = useId();
  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, key: Tab) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const offset = event.key === "ArrowLeft" ? -1 : 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : (TABS.indexOf(key) + offset + TABS.length) % TABS.length;
    event.preventDefault();
    tablist.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  }
  function selectTab(key: Tab) {
    if (tab === key) return;
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set("tab", key);
      return next;
    });
  }
  return (
    <section aria-labelledby="obs-title" className="flex flex-col gap-4">
      <h1 id="obs-title" className="sr-only">{t("family.tabs.observations")}</h1>
      <div ref={tablist} role="tablist" aria-label={t("family.tabs.observations")} className="flex flex-wrap gap-2"
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}>
        {TABS.map((key) => (
          <Button
            key={key} id={`${id}-tab-${key}`} role="tab" aria-selected={tab === key} aria-controls={`${id}-panel-${key}`}
            tabIndex={(focused ?? tab) === key ? 0 : -1}
            variant="neutral" size="compact" className="aria-selected:border-lake aria-selected:bg-lake-soft aria-selected:text-lake"
            onFocus={() => setFocused(key)} onKeyDown={(event) => moveFocus(event, key)} onClick={() => selectTab(key)}
          >
            {t(`family.observations.tabs.${key}`)}
          </Button>
        ))}
      </div>
      {TABS.map((key) => (
        <div key={key} id={`${id}-panel-${key}`} role="tabpanel" aria-labelledby={`${id}-tab-${key}`} hidden={tab !== key} tabIndex={0}>
          {tab === key && (key === "iqcode" ? <IqcodeTab key={rid} onContinue={() => selectTab("iadl")} /> : key === "iadl" ? <IadlTab key={rid} /> : <JournalTab key={rid} />)}
        </div>
      ))}
    </section>
  );
}

function IqcodeTab({ onContinue }: { onContinue: () => void }) {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  const me = useQuery(meQuery);
  const list = useQuestionnaires(rid, "iqcode16");
  const [filling, setFilling] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const format = useDate();
  const name = recipient.data?.display_name;

  if (filling && name) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iqcodeTitle")}</h2>
        <IqcodeForm rid={rid} name={name} onDone={(id) => { setFilling(false); setOpenId(id); setSaved(true); }} onCancel={() => setFilling(false)} />
      </div>
    );
  }
  const valid = (list.data ?? []).filter((q) => q.valid && q.score != null).reverse();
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
        {recipient.isError && !name && (
          <ErrorState message={t("family.observations.loadError")} actions={<Button onClick={() => void recipient.refetch()}>{t("common.retry")}</Button>} />
        )}
        <Button size="lg" className="self-start max-sm:w-full" disabled={!name} onClick={() => setFilling(true)}>{t("family.observations.fill")}</Button>
      </div>
      {saved && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status">{t("family.observations.saved")}</p>
          <Button variant="secondary" onClick={onContinue}>{t("family.observations.continueIadl")}</Button>
        </div>
      )}
      {list.isPending ? (
        <LoadingState nested text={t("common.loading")} />
      ) : list.isError ? (
        <ErrorState message={t("family.observations.loadError")} actions={<Button onClick={() => void list.refetch()}>{t("common.retry")}</Button>} />
      ) : list.data.length === 0 ? (
        <EmptyState text={t("family.observations.none")} />
      ) : (
        <>
          {points.length > 0 && !me.isPending && (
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
                  <button type="button" aria-expanded={openId === q.id} onClick={() => setOpenId(openId === q.id ? null : q.id)} className="flex min-h-control w-full flex-wrap items-center justify-between gap-2 rounded-sm text-left hover:text-lake">
                    <span>
                      <span className="font-semibold">{format.format(new Date(q.created_at))}</span>
                      <span className="text-ink-muted"> · {q.answered_by === me.data?.id ? t("family.observations.byYou") : (q.answered_by_name ?? t("family.observations.unknownAuthor"))}</span>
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
  const data = detail.data;
  if (detail.isError) return <ErrorState className="mt-2" message={t("family.observations.loadError")} actions={<Button onClick={() => void detail.refetch()}>{t("common.retry")}</Button>} />;
  if (!data) return <p role="status" className="mt-2 text-ink-muted">{t("common.loading")}</p>;
  const iqcode = data.kind === "iqcode16";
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
      <ul aria-label={t("family.observations.open")} className="divide-y divide-line">
        {data.items.map(({ key, text, answer }) => (
          <li key={key} className="flex flex-col gap-1 py-2 sm:flex-row sm:justify-between sm:gap-4">
            <span>{iqcode ? `${key}. ${text}` : text}</span>
            <span className="font-semibold sm:max-w-1/2 sm:text-right">
              {t(`family.observations.${iqcode ? "answers" : "iadlAnswers"}.${answer}`)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IadlTab() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const list = useQuestionnaires(rid, "iadl8");
  const [filling, setFilling] = useState(false);
  const overview = useOverview(rid, i18n.language, filling);
  const [openId, setOpenId] = useState<string | null>(null);
  const format = useDate();
  if (filling) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="font-display text-2xl font-semibold">{t("family.observations.iadlTitle")}</h2>
        <IadlForm
          rid={rid} adherence30={overview.data?.medication.adherence_30d}
          adherencePending={overview.isPending} retryAdherence={overview.isError && !overview.data ? () => void overview.refetch() : undefined}
          onDone={(id) => { setFilling(false); setOpenId(id); }} onCancel={() => setFilling(false)}
        />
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
        <LoadingState nested text={t("common.loading")} />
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
                <button type="button" aria-expanded={openId === q.id} onClick={() => setOpenId(openId === q.id ? null : q.id)} className="flex min-h-control w-full flex-wrap items-center justify-between gap-2 rounded-sm text-left hover:text-lake">
                  <time dateTime={q.created_at} className="font-semibold">{format.format(new Date(q.created_at))}</time>
                  <span>{q.valid ? t("family.observations.iadlCount", { count: q.score }) : t("family.observations.iadlInvalid")}</span>
                </button>
                {lost.length > 0 && <span className="font-semibold text-level-notable-fg">{t("family.observations.lost", { areas: lost.join(", ") })}</span>}
                {openId === q.id && <QuestionnaireDetail id={q.id} />}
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
    queryFn: async ({ pageParam, signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/journal", {
        params: { path: { rid }, query: { kind: kind || undefined, before: pageParam } }, signal,
      });
      if (error || !data) throw new Error("journal");
      return data;
    },
    getNextPageParam: (last) => last.next_before ?? undefined,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { response } = await api.DELETE("/api/journal/{entry_id}", { params: { path: { entry_id: id } } });
      if (!response.ok) throw new Error("delete");
    },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ["journal", rid] }),
      queryClient.invalidateQueries({ queryKey: overviewKey(rid) }),
      queryClient.invalidateQueries({ queryKey: signalsKey(rid) }),
    ]),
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
      {feed.data && <section aria-labelledby="journal-counts" className="rounded-md border border-line bg-paper p-4">
        <h3 id="journal-counts" className="font-semibold">{t("family.observations.counts")}</h3>
        <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {JOURNAL_KINDS.filter((k) => (counts[k] ?? 0) > 0).map((k) => (
            <li key={k} className="flex justify-between gap-3"><span>{t(`family.observations.kinds.${k}`)}</span><span className="font-semibold tabular-nums">{counts[k]}</span></li>
          ))}
        </ul>
        {JOURNAL_KINDS.every((k) => !(counts[k] ?? 0)) && <p className="text-ink-muted">{t("family.observations.empty")}</p>}
      </section>}
      <label className="flex w-full max-w-sm flex-col gap-1.5">
        <span className="font-semibold">{t("family.observations.filter")}</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as JournalKind | "")} className="min-h-control w-full rounded-md border-2 border-control-line bg-paper px-3">
          <option value="">{t("family.observations.all")}</option>
          {JOURNAL_KINDS.map((k) => <option key={k} value={k}>{t(`family.observations.kinds.${k}`)}</option>)}
        </select>
      </label>
      {feed.isPending ? (
        <LoadingState nested text={t("common.loading")} />
      ) : feed.isError && !feed.data ? (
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
                  {e.note && <p className="mt-1 max-w-prose wrap-anywhere">{e.note}</p>}
                </div>
                {e.can_delete && (
                  <Button variant="quiet" className="-mx-2 self-start" disabled={remove.isPending} onClick={() => { if (window.confirm(t("family.observations.deleteConfirm"))) remove.mutate(e.id); }}>
                    {t("family.observations.delete")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {remove.isError && <ErrorState message={t("family.observations.deleteError")} />}
          {feed.isFetchNextPageError && <ErrorState message={t("family.observations.loadError")} />}
          {feed.hasNextPage && (
            <Button variant="secondary" className="self-start" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>{t("family.observations.more")}</Button>
          )}
        </>
      )}
    </div>
  );
}
