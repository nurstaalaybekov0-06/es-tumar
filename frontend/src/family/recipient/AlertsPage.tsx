import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { AlertRow } from "./AlertRow";

const KINDS = ["sos", "lost", "fall", "geofence_exit", "geofence_return", "missed_reminder", "decline", "clock_drop", "checkin_missed", "lost_found", "acute_change", "observation_flag", "mood_flag"] as const;

/** `/family/:rid/alerts` — лента тревог с фильтром по типу и «Понятно» (ТЗ 6.1). */
export function AlertsPage() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const kind = KINDS.find((value) => value === params.get("kind"));
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const feed = useInfiniteQuery({
    queryKey: ["alerts", rid, kind ?? "all", lang],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/alerts", {
        params: { path: { rid }, query: { kind: kind ? [kind] : undefined, limit: 20, before: pageParam, lang } }, signal,
      });
      if (error || !data) throw new Error("alerts");
      return data;
    },
    getNextPageParam: (last) => last.next_before ?? undefined,
  });
  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section aria-labelledby="alerts-title" className="flex flex-col gap-4">
      <h1 id="alerts-title" className="font-display text-2xl font-semibold">{t("family.alerts.title")}</h1>
      <label className="flex max-w-sm flex-col gap-1.5">
        <span className="font-semibold">{t("family.alerts.filter")}</span>
        <select
          value={kind ?? ""}
          onChange={(event) => {
            const value = event.target.value;
            setParams((current) => {
              const next = new URLSearchParams(current);
              if (value) next.set("kind", value);
              else next.delete("kind");
              return next;
            });
          }}
          className="min-h-control rounded-md border-2 border-control-line bg-paper px-3 text-base"
        >
          <option value="">{t("family.alerts.all")}</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>{t(`family.alertKinds.${k}`)}</option>
          ))}
        </select>
      </label>
      {feed.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : feed.isLoadingError ? (
        <ErrorState message={t("family.alerts.loadError")} actions={<Button onClick={() => void feed.refetch()}>{t("common.retry")}</Button>} />
      ) : items.length === 0 ? (
        <EmptyState text={t("family.alerts.none")} />
      ) : (
        <>
          <ul className="divide-y divide-line rounded-md border border-line bg-paper px-4">
            {items.map((a) => (
              <li key={a.id}>
                <AlertRow alert={a} rid={rid} />
              </li>
            ))}
          </ul>
          {feed.isFetchNextPageError && <p role="alert">{t("family.alerts.moreError")}</p>}
          {feed.isRefetchError && (
            <ErrorState message={t("family.alerts.loadError")} actions={<Button onClick={() => void feed.refetch()}>{t("common.retry")}</Button>} />
          )}
          {feed.hasNextPage && (
            <Button variant="secondary" className="self-start" disabled={feed.isFetching} onClick={() => void feed.fetchNextPage()}>
              {t(feed.isFetchNextPageError ? "common.retry" : "family.alerts.more")}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
