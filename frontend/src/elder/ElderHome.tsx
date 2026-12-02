import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Schemas } from "@/api/client";
import { emergencyContacts, telHref } from "@/features/safety/contacts";
import { useAwayFromHome } from "@/features/safety/geofenceState";
import { outbox } from "@/lib/outbox";
import { cn } from "@/ui/cn";

import { ElderLanguageSwitch } from "./ElderLanguageSwitch";
import { ElderLayout } from "./ElderLayout";
import { CheckinCard } from "./home/CheckinCard";
import { FamilyNotes } from "./home/FamilyNotes";
import { localClock, localDate, localIsoDate, partOfDay, safeTimeZone } from "./home/time";
import { NextReminderCard } from "./reminders/NextReminderCard";
import { type ReminderEvent, useToday } from "./reminders/reminders";
import { BigAnchor, BigLink } from "./ui/BigButton";
import { CallIcon, HomeIcon, PracticeIcon, WhoIcon } from "./ui/icons";
import { Tile } from "./ui/Tile";
import { useDeviceMe } from "./useDeviceMe";

type Me = Schemas["DeviceMe"];

const MINUTE_MS = 60_000;

const tiles = {
  practice: { to: "/app/practice", Icon: PracticeIcon },
  who: { to: "/app/who", Icon: WhoIcon },
  call: { to: "/app/call", Icon: CallIcon },
  home: { to: "/app/home-info", Icon: HomeIcon },
};
const tileOrder = {
  independent: ["practice", "who", "call", "home"],
  supported: ["call", "who", "home", "practice"],
} as const;

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    function scheduleTick() {
      return window.setTimeout(tick, MINUTE_MS - Date.now() % MINUTE_MS);
    }
    let timer = scheduleTick();
    function tick() {
      setNow(new Date());
      timer = scheduleTick();
    }
    function syncWhenVisible() {
      if (document.hidden) return;
      window.clearTimeout(timer);
      tick();
    }
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, []);
  return now;
}

/** `/app` — главный экран по режиму поддержки (ТЗ 5.2, 8.16): полный, упрощённый, «Простой экран». */
export function ElderHome() {
  const me = useDeviceMe();
  const sentHeartbeat = useRef(false);
  useEffect(() => {
    if (sentHeartbeat.current) return;
    sentHeartbeat.current = true;
    // При открытии — отметка «был в приложении» (ТЗ 8.9.2); без сети в outbox остаётся только последняя.
    void outbox().post({ kind: "heartbeat", body: { client_ts: new Date().toISOString() } }).catch(() => undefined);
  }, []);
  const today = useToday();
  if (!me.data) return null; // RequireDevice уже загрузил профиль
  return <HomeScreen me={me.data} profileUpdatedAt={me.dataUpdatedAt} refreshProfile={me.refetch} reminders={today.events} reminderSkew={today.skew} />;
}

export function HomeScreen({ me, profileUpdatedAt, refreshProfile, reminders, reminderSkew = 0 }: {
  me: Me;
  profileUpdatedAt?: number;
  refreshProfile?: () => void;
  reminders?: ReminderEvent[];
  reminderSkew?: number;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const zone = safeTimeZone(me.timezone);
  const today = localIsoDate(now, zone);
  const profileDay = profileUpdatedAt ? localIsoDate(new Date(profileUpdatedAt), zone) : null;
  useEffect(() => {
    if (profileDay && profileDay !== today) refreshProfile?.();
  }, [profileDay, refreshProfile, today]);
  const clock = localClock(now, zone);
  const level = me.support_level;
  const simple = level === "supervised";
  const away = useAwayFromHome(now.getTime());
  // «Простой экран»: «Позвонить родным» сразу набирает первый экстренный контакт (ТЗ 8.16.2).
  const [firstContact] = emergencyContacts(me.relatives);

  return (
    <ElderLayout home className="max-sm:px-3">
      <header className="flex flex-col items-center gap-1 text-center">
        <p className={cn("font-semibold tabular-nums", simple ? "text-elder-hero" : "text-elder-time")} data-testid="elder-time">
          <time dateTime={now.toISOString()}>{clock.text}</time>
        </p>
        <p className={simple ? "text-elder-h font-semibold" : "text-elder-lg"}>{localDate(now, zone, i18n.language)}</p>
        {level !== "supported" && (
          <p className={simple ? "text-elder-h" : "text-elder"}>{t(`elder.partOfDay.${partOfDay(clock.hour)}`)}</p>
        )}
      </header>

      {level === "independent" && (
        <p className="text-elder-lg font-semibold wrap-anywhere">{t("elder.greeting", { name: me.display_name })}</p>
      )}

      {away && (
        <BigLink to="/app/home-info" variant="neutral" className="border-4 border-apricot bg-apricot-soft">
          {t("safety.farFromHome")}
        </BigLink>
      )}

      <CheckinCard
        recipientId={me.id}
        now={now}
        zone={zone}
        enabled={me.checkin_enabled}
        deadline={me.checkin_deadline}
        checkedInToday={me.checked_in_today}
        profileAt={profileUpdatedAt ? new Date(profileUpdatedAt) : undefined}
        simple={simple}
      />

      <FamilyNotes messages={me.messages} simple={simple} />

      {/* TODO(QUESTION-13): в «С поддержкой» баннер тоже — проверка идёт вместе с родственником (ТЗ 8.5, 8.16.1). */}
      {!simple && me.test_due && (
        <BigLink to="/app/check" className="flex-col gap-1">
          <span>{t("elder.checkDueTitle")}</span>
          <span className="text-elder font-normal">{t("elder.checkDueLead")}</span>
        </BigLink>
      )}

      {reminders && <NextReminderCard events={reminders} now={new Date(now.getTime() + reminderSkew)} zone={zone} />}

      {simple ? (
        firstContact?.phone ? (
          <BigAnchor href={telHref(firstContact.phone)} size="large">
            {t("elder.callFamily")}
          </BigAnchor>
        ) : (
          <BigLink to="/app/call" size="large">
            {t("elder.callFamily")}
          </BigLink>
        )
      ) : (
        <nav aria-label={t("common.appName")} className="grid grid-cols-2 gap-4">
          {tileOrder[level].map((key) => {
            const { to, Icon } = tiles[key];
            // Метка «сегодня», если сегодня ещё не занимались (ТЗ 5.2).
            const badge = key === "practice" && !me.practiced_today ? t("elder.tile.today") : undefined;
            return <Tile key={key} to={to} icon={<Icon />} label={t(`elder.tile.${key}`)} badge={badge} />;
          })}
        </nav>
      )}

      <div className="sticky bottom-0 z-10 bg-paper py-2">
        <BigLink to="/app/help" variant="danger" size={simple ? "large" : undefined}>
          {t("elder.help")}
        </BigLink>
      </div>

      <ElderLanguageSwitch recipientId={me.id} />
    </ElderLayout>
  );
}
