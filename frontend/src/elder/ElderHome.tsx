import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { cn } from "@/ui/cn";

import { ElderLanguageSwitch } from "./ElderLanguageSwitch";
import { ElderLayout } from "./ElderLayout";
import { localClock, localDate, partOfDay, safeTimeZone } from "./home/time";
import { BigLink } from "./ui/BigButton";
import { CallIcon, HomeIcon, PracticeIcon, WhoIcon } from "./ui/icons";
import { Tile } from "./ui/Tile";
import { useDeviceMe } from "./useDeviceMe";

type Me = Schemas["DeviceMe"];

/** Текущее время, обновляется каждые 15 с (минуты на экране меняются вовремя). */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** `/app` — главный экран по режиму поддержки (ТЗ 5.2, 8.16): полный, упрощённый, «Простой экран». */
export function ElderHome() {
  const me = useDeviceMe();
  useEffect(() => {
    // При открытии — отметка «был в приложении» (ТЗ 8.9.2); геолокация — отдельной задачей.
    void api.POST("/api/device/heartbeat", { body: { client_ts: new Date().toISOString() } }).catch(() => undefined);
  }, []);
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <HomeScreen me={me.data} />;
}

export function HomeScreen({ me }: { me: Me }) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const zone = safeTimeZone(me.timezone);
  const clock = localClock(now, zone);
  const simple = me.support_level === "supervised";

  return (
    <ElderLayout home>
      <header className="flex flex-col items-center gap-1 text-center">
        <p className={cn("font-semibold tabular-nums", simple ? "text-elder-hero" : "text-elder-time")} data-testid="elder-time">
          <time dateTime={now.toISOString()}>{clock.text}</time>
        </p>
        <p className={simple ? "text-elder-h font-semibold" : "text-elder-lg"}>{localDate(now, zone, i18n.language)}</p>
        {me.support_level !== "supported" && (
          <p className={simple ? "text-elder-h" : "text-elder"}>{t(`elder.partOfDay.${partOfDay(clock.hour)}`)}</p>
        )}
      </header>

      {me.support_level === "independent" && (
        <p className="text-elder-lg font-semibold">{t("elder.greeting", { name: me.display_name })}</p>
      )}

      {me.support_level === "independent" && me.test_due && (
        <BigLink to="/app/check" className="flex-col gap-1">
          <span>{t("elder.checkDueTitle")}</span>
          <span className="text-elder font-normal">{t("elder.checkDueLead")}</span>
        </BigLink>
      )}

      {simple ? (
        <BigLink to="/app/call" className="min-h-control-xl text-elder-h">
          {t("elder.callFamily")}
        </BigLink>
      ) : (
        <nav aria-label={t("common.appName")} className="grid grid-cols-2 gap-4">
          <Tile to="/app/practice" icon={<PracticeIcon />} label={t("elder.tile.practice")} />
          <Tile to="/app/who" icon={<WhoIcon />} label={t("elder.tile.who")} />
          <Tile to="/app/call" icon={<CallIcon />} label={t("elder.tile.call")} />
          <Tile to="/app/home-info" icon={<HomeIcon />} label={t("elder.tile.home")} />
        </nav>
      )}

      <BigLink to="/app/help" variant="danger" className={simple ? "min-h-control-xl text-elder-h" : undefined}>
        {t("elder.help")}
      </BigLink>

      <ElderLanguageSwitch />
    </ElderLayout>
  );
}
