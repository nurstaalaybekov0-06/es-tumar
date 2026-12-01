import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { isExcluded } from "./sessionContext";
import { GAME_KEYS, mainValue, normBand, type GameKey } from "./gameNorm";

const GameChart = lazy(() => import("./GameChart"));

/** `/family/:rid/games` — по каждой игре график основной метрики с полосой нормы и последние занятия (ТЗ 6.1). */
export function GamesPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const games = useQuery({
    queryKey: ["games", rid, "all"],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/games", { params: { path: { rid }, query: { days: 120 } } });
      if (error || !data) throw new Error("games");
      return data;
    },
  });
  if (games.isPending) return <LoadingState text={t("common.loading")} />;
  if (games.isError) return <ErrorState message={t("family.games.loadError")} actions={<Button onClick={() => void games.refetch()}>{t("common.retry")}</Button>} />;
  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">{t("family.games.title")}</h1>
      {GAME_KEYS.map((game) => (
        <GameSection key={game} game={game} results={games.data.filter((r) => r.game === game)} />
      ))}
    </div>
  );
}

function GameSection({ game, results }: { game: GameKey; results: Schemas["GameOut"][] }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long" });
  const counted = results.filter((r) => r.counts_for_index && !isExcluded(r.context));
  const points = [...counted].reverse().map((r) => ({ day: r.local_day, value: mainValue(game, r.metrics) }));
  const unit = game === "pairs" ? "%" : game === "trail" ? " с" : "";
  return (
    <section aria-labelledby={`game-${game}`} className="flex flex-col gap-3 rounded-md border border-line bg-paper p-4 sm:p-5">
      <h2 id={`game-${game}`} className="text-lg font-semibold">
        {t(`family.games.names.${game}`)} <span className="font-normal text-ink-muted">· {t(`family.games.metric.${game}`)}</span>
      </h2>
      {results.length === 0 ? (
        <EmptyState text={t("family.games.none")} />
      ) : (
        <>
          <Suspense fallback={<div className="h-48 rounded-md bg-sage" />}>
            <GameChart points={points} band={normBand(game, results)} integer={game === "sequence"} />
          </Suspense>
          <p className="text-sm text-ink-muted">{t("family.games.band")}</p>
          <h3 className="font-semibold">{t("family.games.table")}</h3>
          <table className="w-full max-w-md text-left">
            <thead>
              <tr className="border-b border-line text-sm text-ink-muted">
                <th scope="col" className="py-1 font-normal">{t("family.games.date")}</th>
                <th scope="col" className="py-1 text-right font-normal">{t("family.games.value")}</th>
              </tr>
            </thead>
            <tbody>
              {results.slice(0, 7).map((r) => {
                const excluded = isExcluded(r.context) || !r.counts_for_index;
                return (
                  <tr key={r.id} className={cn("border-b border-line", excluded && "text-ink-muted")}>
                    <td className="py-2">
                      {format.format(new Date(r.local_day))}
                      {isExcluded(r.context) && <span className="block text-sm">{t("family.games.excluded")}</span>}
                    </td>
                    <td className="py-2 text-right font-semibold tabular-nums">
                      {mainValue(game, r.metrics) ?? "—"}
                      {unit}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
