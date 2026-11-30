import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, Outlet, useLocation } from "react-router";

import { deviceToken } from "@/lib/deviceToken";

import { ElderLayout } from "./ElderLayout";
import { BigButton } from "./ui/BigButton";
import { useDeviceMe } from "./useDeviceMe";

const BEFORE_CONSENT = new Set(["/app/setup", "/app/consent"]);

/**
 * Любой `/app/*` без токена → `/app/pair` (токен восстанавливается из копии в IndexedDB).
 * До согласия пожилого — только настройка и экран согласия (ТЗ 4.3, шаг 6).
 */
export function RequireDevice() {
  const { t } = useTranslation();
  const location = useLocation();
  const [token, setToken] = useState<string | null | undefined>(() => deviceToken.read() ?? undefined);
  useEffect(() => {
    if (token === undefined) void deviceToken.restore().then((value) => setToken(value));
  }, [token]);
  const me = useDeviceMe({ enabled: typeof token === "string" });

  if (token === null) return <Navigate to="/app/pair" replace />;
  if (token === undefined || me.isPending) {
    return (
      <ElderLayout home>
        <p role="status" className="text-elder-lg">{t("common.loading")}</p>
      </ElderLayout>
    );
  }
  if (me.isError) {
    return (
      <ElderLayout home>
        <p role="alert" className="text-elder-lg">{t("elder.error")}</p>
        <BigButton onClick={() => void me.refetch()}>{t("elder.retry")}</BigButton>
      </ElderLayout>
    );
  }
  if (!me.data.consent_given && !BEFORE_CONSENT.has(location.pathname.replace(/\/+$/, ""))) {
    return <Navigate to="/app/consent" replace />;
  }
  return <Outlet />;
}
