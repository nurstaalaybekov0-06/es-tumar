import { useMutation, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { api, type Schemas } from "@/api/client";
import { formatAgo } from "@/lib/time";
import { ReportButton } from "@/family/report/ReportButton";
import { Button, ButtonLink } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { ApiFailure, canConfirm, useConfirmEvent } from "../reminders/api";
import { dayKey } from "../reminders/history";
import { useReminderNow } from "../reminders/useReminderNow";
import { DayNoteForm } from "../messages/DayNoteForm";
import { JournalQuickAdd } from "../observations/JournalQuickAdd";
import { AlertRow } from "./AlertRow";
import { clockTone, domainTone, indexTone, signalTone, TONE_CLASS } from "./levels";
import { overviewKey } from "./useRecipientData";

const IndexChart = lazy(() => import("./IndexChart"));

type Overview = Schemas["OverviewOut"];
const DOMAINS = ["memory", "speed", "visuospatial", "language"] as const;
const UNREAD_SHOWN = 3; // баннер не должен заслонять карточку «Сигналы»

function Card({ title, children, className, titleId }: { title: string; children: ReactNode; className?: string; titleId?: string }) {
  return (
    <section aria-labelledby={titleId} className={cn("flex min-w-0 flex-col gap-3 rounded-md border border-line bg-paper p-4 sm:p-5", className)}>
      <h2 id={titleId} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function useDateFormat(dateOnly = false) {
  const { i18n } = useTranslation();
  return new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long", timeZone: dateOnly ? "UTC" : undefined });
}

/** Обзор близкого (ТЗ 6.1): главное — карточка «Сигналы» и «Что делать дальше». */
export function OverviewView({ data, rid }: { data: Overview; rid: string }) {
  const { t, i18n } = useTranslation();
  const r = data.recipient;
  const supervised = r.support_level === "supervised";
  const unread = data.unread_alerts.filter((alert) => alert.severity !== "info" && !alert.acknowledged_at);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">{t("family.tabs.overview")}</h1>
      <p className="text-ink-muted">
        {t(r.active_devices > 0 ? "family.overview.deviceConnected" : "family.overview.noDevice")}
        {r.last_seen_at
          ? ` · ${t("family.overview.lastSeen", { time: formatAgo(new Date(r.last_seen_at), i18n.language) })}`
          : r.active_devices > 0 && ` · ${t("family.overview.neverSeen")}`}
        {` · ${r.last_location_at ? t("family.overview.locationAt", { time: formatAgo(new Date(r.last_location_at), i18n.language) }) : t("family.overview.locationNone")}`}
      </p>

      {/* «Под присмотром»: лекарство часто даёт ухаживающий — «Отметить вручную» на первом экране (ТЗ 8.16.2). */}
      {supervised && <MedicationCard data={data} rid={rid} />}

      <SignalsCard signals={data.signals} rid={rid} />

      {unread.length > 0 && (
        <section aria-labelledby="unread-title" className="rounded-md border-2 border-apricot bg-apricot-soft px-4 py-2">
          <h2 id="unread-title" className="pt-2 font-semibold">
            {t("family.overview.unreadTitle")}
          </h2>
          <ul className="divide-y divide-line">
            {unread.slice(0, UNREAD_SHOWN).map((a) => (
              <li key={a.id}>
                <AlertRow alert={a} rid={rid} compact />
              </li>
            ))}
          </ul>
          {unread.length > UNREAD_SHOWN && (
            <Link to={`/family/${rid}/alerts`} className="mb-2 flex min-h-control-small w-fit items-center rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
              {t("family.overview.moreUnread", { count: unread.length - UNREAD_SHOWN })}
            </Link>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {supervised ? (
          <>
            <ObservationsCard data={data} rid={rid} />
            <Card title={t("family.overview.indexTitle")}>
              <p>{t("family.overview.indexOff")}</p>
            </Card>
          </>
        ) : (
          <>
            <IndexCard data={data} rid={rid} />
            <ClockCard data={data} rid={rid} />
            <DomainsCard data={data} />
            <ObservationsCard data={data} rid={rid} />
          </>
        )}
        {!supervised && <MedicationCard data={data} rid={rid} />}
        {/* «Написать сообщение на экран» — прямо на обзоре (ТЗ 6.1, 8.18.1). */}
        <Card title={t("family.messages.overviewTitle")} titleId="day-note-title">
          <DayNoteForm rid={rid} timeZone={r.timezone} />
          <Link to={`/family/${rid}/messages`} className="w-fit rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
            {t("family.messages.all")}
          </Link>
        </Card>
        {r.checkin_enabled && (
          <Card title={t("family.overview.checkinTitle")}>
            <p className={r.checked_in_today ? "font-semibold text-primary" : ""}>
              {r.checked_in_today && r.last_checkin_at
                ? `${t("family.overview.checkinDone")} · ${new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date(r.last_checkin_at))}`
                : t("family.overview.checkinWaiting")}
            </p>
          </Card>
        )}
      </div>

      <Card title={t("family.overview.alertsTitle")} titleId="recent-alerts">
        {data.recent_alerts.length === 0 ? (
          <p className="text-ink-muted">{t("family.overview.alertsNone")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.recent_alerts.map((a) => (
              <li key={a.id}>
                <AlertRow alert={a} rid={rid} compact />
              </li>
            ))}
          </ul>
        )}
        <Link to={`/family/${rid}/alerts`} className="w-fit rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
          {t("family.overview.allAlerts")}
        </Link>
      </Card>
    </div>
  );
}

function SignalsCard({ signals, rid }: { signals: Schemas["SignalsOut"]; rid: string }) {
  const { t } = useTranslation();
  const tone = signalTone(signals.level);
  return (
    <section aria-labelledby="signals-title" className="overflow-hidden rounded-lg border-2 border-ink bg-paper">
      <div className={cn("flex flex-col gap-2 p-4 sm:p-6", TONE_CLASS[tone])}>
        <h2 id="signals-title" className="text-sm font-semibold">
          {t("family.overview.signalsTitle")}
        </h2>
        <p className="font-display text-2xl font-semibold sm:text-3xl" data-testid="signal-level">
          {signals.title}
        </p>
        <p className="max-w-prose">{signals.text}</p>
      </div>
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <ul className="grid gap-3 sm:grid-cols-2">
          {signals.sources.map((s) => (
            <li key={s.key} className="flex gap-3">
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-full text-sm font-semibold",
                  s.status === "warn" ? TONE_CLASS.notable : s.status === "ok" ? TONE_CLASS.ok : TONE_CLASS.neutral,
                )}
              >
                {s.status === "warn" ? "⚠" : s.status === "ok" ? "✓" : "—"}
              </span>
              <div>
                <p className="font-semibold">{s.title}</p>
                {s.status === "warn" ? (
                  <ul className="text-sm">
                    {s.reasons.map((reason) => (
                      <li key={reason.code}>{reason.text}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-muted">{s.status === "na" ? t("family.overview.sourceNa") : t("family.overview.sourceOk")}</p>
                )}
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-start gap-3">
          <ButtonLink to={`/family/${rid}/next-steps`} size="lg" className={cn("max-sm:w-full", signals.level === "urgent" && "bg-danger-hover hover:bg-danger-hover")} variant={signals.level === "urgent" ? "danger" : "primary"}>
            {t("family.overview.nextSteps")}
          </ButtonLink>
          <ReportButton rid={rid} />
        </div>
      </div>
    </section>
  );
}

function IndexCard({ data, rid }: { data: Overview; rid: string }) {
  const { t } = useTranslation();
  const index = data.index;
  const format = useDateFormat(true);
  const trend = index.trend;
  const points = index.points.flatMap(({ day, value }) => value == null ? [] : [{ day, value }]);
  const waiting = index.baseline_ready || index.sessions_to_baseline === 0
    ? t("family.overview.indexNoCurrentValue")
    : index.sessions_to_baseline == null
      ? t("family.overview.collectingUnknown")
      : t("family.overview.collecting", { count: index.sessions_to_baseline });
  return (
    <Card title={t("family.overview.indexTitle")} className="lg:col-span-2">
      {index.baseline_ready && index.value != null ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <p className={cn("rounded-md px-3 font-display text-display font-semibold leading-tight", TONE_CLASS[indexTone(index.label)])} data-testid="index-value">
            {Math.round(index.value)}
          </p>
          <p className="pb-2">
            {trend == null
              ? t("family.overview.trendNone")
              : Math.round(trend) === 0
                ? t("family.overview.trendSame")
                : t(trend > 0 ? "family.overview.trendUp" : "family.overview.trendDown", { value: Math.abs(Math.round(trend)) })}
          </p>
        </div>
      ) : (
        <p className="text-lg">{waiting}</p>
      )}
      <p className="text-sm text-ink-muted">{t("family.overview.indexCaption")}</p>
      {points.length > 0 ? (
        <>
          <h3 className="mt-2 font-semibold">{t("family.overview.chartTitle")}</h3>
          <Suspense fallback={<div className="h-56 rounded-md bg-sage sm:h-64" />}>
            <IndexChart index={index} rid={rid} />
          </Suspense>
          <p className="text-sm text-ink-muted">{t("family.overview.chartBand")}</p>
          <details className="text-sm">
            <summary className="min-h-control-small cursor-pointer py-2 font-semibold text-lake">{t("family.overview.chartValues")}</summary>
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {[...points].reverse().map((point) => (
                <div key={point.day} className="flex justify-between gap-2 border-b border-line py-1">
                  <dt><time dateTime={point.day}>{format.format(new Date(point.day))}</time></dt>
                  <dd className="font-semibold tabular-nums">{Math.round(point.value)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      ) : !index.baseline_ready && index.sessions_to_baseline !== 0 && <p className="text-ink-muted">{t("family.overview.chartEmpty")}</p>}
      {index.checks.length > 0 && (
        <ul aria-label={t("family.overview.chartChecks")} className="flex flex-wrap gap-2 text-sm">
          {index.checks.map((c) => (
            <li key={c.clock_test_id}>
              <Link to={`/family/${rid}/tests/clock/${c.clock_test_id}`} className="flex min-h-control-small items-center rounded-full border border-lake px-3 text-lake hover:bg-lake-soft">
                {t("family.overview.chartCheck")} · {format.format(new Date(c.day))} · {t("family.tests.score", { total: c.total })}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DomainsCard({ data }: { data: Overview }) {
  const { t } = useTranslation();
  const byKey = new Map(data.index.domains.map((d) => [d.key, d]));
  return (
    <Card title={t("family.overview.domainsTitle")}>
      <ul className="grid grid-cols-2 gap-3">
        {DOMAINS.map((key) => {
          const domain = byKey.get(key);
          return (
            <li key={key} className={cn("flex flex-col gap-1 rounded-md p-3", TONE_CLASS[domainTone(domain?.label)])}>
              <span className="text-sm">{t(`family.overview.domains.${key}`)}</span>
              <span className="font-semibold">{t(`family.overview.domainLabel.${domain?.label ?? "none"}`)}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function ClockCard({ data, rid }: { data: Overview; rid: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const format = useDateFormat();
  const clock = data.last_clock_test;
  const request = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/request-test", { params: { path: { rid } } });
      if (error || !data) throw new Error("request-test");
      return data;
    },
    onSuccess: async ({ test_requested_at }) => {
      const queryKey = overviewKey(rid);
      const fetching = { queryKey, fetchStatus: "fetching" } as const;
      const inFlight = queryClient.getQueryCache().findAll(fetching).map((query) => query.queryKey);
      await queryClient.cancelQueries(fetching);
      queryClient.setQueriesData<Overview>({ queryKey }, (view) => view && { ...view, test_requested_at });
      await Promise.all(inFlight.map((key) => queryClient.invalidateQueries({ queryKey: key, exact: true })));
    },
  });
  return (
    <Card title={t("family.overview.clockTitle")}>
      {clock ? (
        <Link to={`/family/${rid}/tests/clock/${clock.id}`} className="flex items-center gap-4 rounded-md hover:bg-sage">
          {clock.thumbnail && <img src={clock.thumbnail} alt="" width={96} height={96} loading="lazy" className="size-24 shrink-0 rounded-md border border-line bg-paper" />}
          <span className="flex flex-col gap-1">
            <span className={cn("w-fit rounded-md px-2 text-xl font-semibold", TONE_CLASS[clockTone(clock.level)])}>
              {t("family.overview.clockScore", { total: clock.total })}
            </span>
            <span className="text-sm text-ink-muted">{format.format(new Date(clock.created_at))}</span>
          </span>
        </Link>
      ) : (
        <p className="text-ink-muted">{t("family.overview.clockNone")}</p>
      )}
      <p>
        {data.next_check_in_days == null
          ? t("family.overview.checkOff")
          : data.next_check_in_days === 0
            ? t("family.overview.checkDue")
            : t("family.overview.nextCheck", { count: data.next_check_in_days })}
      </p>
      {data.next_check_in_days != null &&
        (data.test_requested_at ? (
          <p role="status" className="font-semibold text-primary">{t("family.overview.requested")}</p>
        ) : (
          <Button variant="secondary" className="self-start" disabled={request.isPending} onClick={() => request.mutate()}>
            {t("family.overview.requestTest")}
          </Button>
        ))}
      {request.isError && <p role="alert">{t("family.overview.requestError")}</p>}
    </Card>
  );
}

function ObservationsCard({ data, rid }: { data: Overview; rid: string }) {
  const { t } = useTranslation();
  const format = useDateFormat();
  const last = data.observations.last_iqcode;
  const summary = last ? t(`family.iqcodeSummary.${!last.valid ? "invalid" : last.flags.includes("iqcode_threshold") ? "threshold" : "ok"}`) : "";
  return (
    <Card title={t("family.overview.obsTitle")}>
      <p>{last ? t("family.overview.obsLast", { date: format.format(new Date(last.created_at)), summary }) : t("family.overview.obsNone")}</p>
      <p className="text-ink-muted">
        {data.observations.next_questionnaire_in_days === 0
          ? t("family.overview.questionnaireDue")
          : t("family.overview.nextQuestionnaire", { count: data.observations.next_questionnaire_in_days })}
      </p>
      <h3 className="font-semibold">{t("family.observations.quickAdd")}</h3>
      <JournalQuickAdd rid={rid} />
      <ButtonLink to={`/family/${rid}/observations`} variant="secondary" className="self-start">
        {t("family.overview.toObservations")}
      </ButtonLink>
    </Card>
  );
}

function MedicationCard({ data, rid }: { data: Overview; rid: string }) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirmEvent(rid);
  const queryClient = useQueryClient();
  const now = useReminderNow();
  const timeZone = data.recipient.timezone;
  const today = dayKey(new Date(now), timeZone);
  const previousDay = useRef(today);
  useEffect(() => {
    if (previousDay.current === today) return;
    previousDay.current = today;
    void queryClient.invalidateQueries({ queryKey: overviewKey(rid) });
  }, [queryClient, rid, today]);
  const time = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const pct = (v: number | null) => (v == null ? t("family.overview.noData") : `${v}%`);
  const meds = data.medication;
  const events = meds.today.filter((event) => dayKey(new Date(event.scheduled_for), timeZone) === today);
  return (
    <Card title={t("family.overview.medsTitle")} titleId="meds-title">
      {events.length === 0 ? (
        <p className="text-ink-muted">{t("family.overview.medsNone")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {events.map((e) => {
            const at = time.format(new Date(e.scheduled_for));
            return (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-1.5">
                <span className="min-w-0 wrap-anywhere">
                  {at} — {e.title}
                  <span role="status" className={cn("ms-2 font-semibold", e.status === "confirmed" ? "text-primary" : e.status === "missed" ? "text-level-notable-fg" : "text-ink-muted")}>
                    {t(`family.overview.medStatus.${e.status}`)}
                  </span>
                </span>
                {canConfirm(e, now) && (
                  <Button
                    variant="secondary"
                    size="compact"
                    aria-disabled={confirm.isPending || undefined}
                    aria-label={t("family.overview.medsConfirmLabel", { time: at, title: e.title })}
                    onClick={() => { if (!confirm.isPending) confirm.mutate(e.id); }}
                  >
                    {t("family.overview.medsConfirm")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {confirm.isError && (
        <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">
          {t(confirm.error instanceof ApiFailure && confirm.error.code === "EVENT_NOT_DUE" ? "family.reminders.history.notDue" : "family.overview.medsConfirmError")}
        </p>
      )}
      <p className="text-sm text-ink-muted">{t("family.overview.adherence", { week: pct(meds.adherence_7d), month: pct(meds.adherence_30d) })}</p>
      <Link to={`/family/${rid}/reminders`} className="w-fit rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
        {t("family.overview.medsAll")}
      </Link>
    </Card>
  );
}
