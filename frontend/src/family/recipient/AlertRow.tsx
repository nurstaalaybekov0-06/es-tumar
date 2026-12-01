import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { formatAgo } from "@/lib/time";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { alertTone, TONE_CLASS } from "./levels";

type Alert = Schemas["AlertOut"];

/** Тревога в ленте: что случилось, когда, текст и «Понятно». */
export function AlertRow({ alert, compact = false }: { alert: Alert; compact?: boolean }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const ack = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST("/api/alerts/{alert_id}/ack", { params: { path: { alert_id: alert.id } } });
      if (error) throw new Error("ack");
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["overview"] }),
        queryClient.invalidateQueries({ queryKey: ["alerts"] }),
      ]);
    },
  });
  const tone = alertTone(alert.kind, alert.severity);
  const title = t(`family.alertKinds.${alert.kind}`, { defaultValue: alert.kind });
  return (
    <div className={cn("flex gap-2 py-3 sm:gap-4", compact ? "flex-row items-center justify-between" : "flex-col sm:flex-row sm:items-start sm:justify-between")}>
      <div className="flex gap-3">
        <span aria-hidden="true" className={cn("mt-1.5 size-3 shrink-0 rounded-full", TONE_CLASS[tone].split(" ")[0])} />
        <div>
          <p className="font-semibold">{title}</p>
          <p className="text-sm text-ink-muted">
            <time dateTime={alert.created_at}>{formatAgo(new Date(alert.created_at), i18n.language)}</time>
            {alert.acknowledged_at && ` · ${t("family.alerts.acked")}`}
          </p>
          {!compact && alert.text && <p className="mt-1 max-w-prose">{alert.text}</p>}
        </div>
      </div>
      {!alert.acknowledged_at && (
        <Button variant="neutral" size="compact" className="shrink-0 self-start" disabled={ack.isPending} onClick={() => ack.mutate()}>
          {t("family.overview.ack")}
        </Button>
      )}
    </div>
  );
}
