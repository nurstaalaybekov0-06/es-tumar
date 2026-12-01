import { useMutation, useMutationState, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { formatAgo } from "@/lib/time";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { alertTone, TONE_CLASS } from "./levels";
import { overviewKey } from "./useRecipientData";

type Alert = Schemas["AlertOut"];

/** Тревога в ленте: что случилось, когда, текст и «Понятно». */
export function AlertRow({ alert, rid, compact = false }: { alert: Alert; rid: string; compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const errorId = useId();
  const mutationKey = ["ack-alert", rid, alert.id];
  const pending = useMutationState({ filters: { mutationKey, exact: true, status: "pending" } }).length > 0;
  const ack = useMutation({
    mutationKey,
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/alerts/{alert_id}/ack", { params: { path: { alert_id: alert.id } } });
      if (error || !data) throw new Error("ack");
      return data;
    },
    onSuccess: async ({ acknowledged_at, acknowledged_by }) => {
      const overview = { queryKey: overviewKey(rid) };
      const feed = { queryKey: ["alerts", rid] };
      const update = (item: Alert) => item.id === alert.id ? { ...item, acknowledged_at, acknowledged_by } : item;
      queryClient.setQueriesData<Schemas["OverviewOut"]>(overview, (data) => data && {
        ...data,
        recent_alerts: data.recent_alerts.map(update),
        unread_alerts: data.unread_alerts.filter((item) => item.id !== alert.id),
      });
      queryClient.setQueriesData<InfiniteData<Schemas["AlertPage"]>>(feed, (data) => data && {
        ...data,
        pages: data.pages.map((page) => ({ ...page, items: page.items.map(update) })),
      });
      await Promise.all([
        // Если чтение началось до подтверждения, его ответ может содержать старое состояние.
        queryClient.invalidateQueries({ ...overview, fetchStatus: "fetching" }),
        queryClient.invalidateQueries({ ...feed, fetchStatus: "fetching" }),
        queryClient.invalidateQueries({ queryKey: ["recipients"] }),
      ]);
    },
  });
  const tone = alertTone(alert.kind, alert.severity);
  const title = t(`family.alertKinds.${alert.kind}`, { defaultValue: alert.kind });
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-2 py-3 sm:gap-4", !compact && "flex-col sm:flex-row")}>
      <div className="flex gap-3">
        <span aria-hidden="true" className={cn("mt-1.5 size-3 shrink-0 rounded-full border border-current", TONE_CLASS[tone])} />
        <div className="min-w-0 wrap-anywhere">
          <p className="font-semibold">{title}</p>
          <p className="text-sm text-ink-muted">
            <span className="sr-only">{t(`family.alerts.severity.${alert.severity}`)}. </span>
            <time dateTime={alert.created_at}>{formatAgo(new Date(alert.created_at), i18n.language)}</time>
            {(alert.acknowledged_at || pending) && <span role="status">{` · ${t("family.alerts.acked")}`}</span>}
          </p>
          {!compact && alert.text && <p className="mt-1 max-w-prose">{alert.text}</p>}
          {!alert.acknowledged_at && ack.isError && <p id={errorId} role="alert" className="mt-1 text-sm text-ink">{t("family.alerts.ackError")}</p>}
        </div>
      </div>
      {!alert.acknowledged_at && (
        <Button
          variant="neutral" size="compact" className="shrink-0 self-start aria-disabled:cursor-wait aria-disabled:bg-sage"
          aria-label={t("family.alerts.ackLabel", { title })} aria-disabled={pending} aria-describedby={ack.isError ? errorId : undefined}
          onClick={() => { if (!pending) ack.mutate(); }}
        >
          {t("family.overview.ack")}
        </Button>
      )}
    </div>
  );
}
