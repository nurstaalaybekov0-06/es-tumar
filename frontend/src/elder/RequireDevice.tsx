import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, Outlet, useLocation } from "react-router";

import { FallAlarm } from "@/features/safety/FallAlarm";
import { FallDetection } from "@/features/safety/FallDetection";
import { LocationHeartbeat } from "@/features/safety/LocationHeartbeat";
import { deviceToken } from "@/lib/deviceToken";

import { readElderLanguage } from "./deviceLanguage";
import { ElderLayout } from "./ElderLayout";
import { ReminderWatcher } from "./reminders/useReminderWatcher";
import { BigButton } from "./ui/BigButton";
import { useDeviceMe, useDeviceSession } from "./useDeviceMe";

const BEFORE_CONSENT = new Set(["/app/setup", "/app/consent"]);

/**
 * Любой `/app/*` без токена → `/app/pair` (токен восстанавливается из копии в IndexedDB).
 * До согласия пожилого — только настройка и экран согласия (ТЗ 4.3, шаг 6).
 */
export function RequireDevice() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const { token, version } = useDeviceSession();
  const [restored, setRestored] = useState(() => Boolean(deviceToken.read()));
  const initializedLanguage = useRef<number>(undefined);
  const me = useDeviceMe();
  useEffect(() => {
    if (restored) return;
    let active = true;
    void deviceToken.restore().then(() => {
      if (active) setRestored(true);
    });
    return () => { active = false; };
  }, [restored]);
  const locale = me.data?.locale;
  const recipientId = me.data?.id;
  useLayoutEffect(() => {
    if (!locale || !recipientId || initializedLanguage.current === version) return;
    initializedLanguage.current = version;
    void i18n.changeLanguage(readElderLanguage(recipientId) ?? locale);
  }, [i18n, locale, recipientId, version]);

  if (restored && token === null) return <Navigate to="/app/pair" replace />;
  const path = location.pathname.replace(/\/+$/, "").toLowerCase();
  const home = path === "/app";
  if (!restored || me.isPending) {
    return (
      <ElderLayout home={home}>
        <p role="status" className="text-elder-lg">{t("common.loading")}</p>
      </ElderLayout>
    );
  }
  if (!me.data) {
    return (
      <ElderLayout home={home}>
        <p role="alert" className="text-elder-lg">{t("elder.error")}</p>
        <BigButton onClick={() => void me.refetch()}>{t("elder.retry")}</BigButton>
      </ElderLayout>
    );
  }
  if (!me.data.consent_given && !BEFORE_CONSENT.has(path)) {
    return <Navigate to="/app/consent" replace />;
  }
  return (
    <>
      {me.data.consent_given && <ReminderWatcher />}
      {me.data.consent_given && <LocationHeartbeat />}
      {me.data.consent_given && me.data.fall_detection_enabled && <FallDetection />}
      <Outlet />
      {me.data.consent_given && <FallAlarm />}
    </>
  );
}
