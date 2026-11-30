import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation } from "react-router";

import { loginPath } from "@/lib/returnTo";
import { LoadingState } from "@/ui/states";

import { useAuth } from "./authContext";

/** Кабинет и приглашения — только после входа; без сессии — на вход с возвратом сюда же. */
export function RequireFamilyAuth({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { loading, session } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <LoadingState text={t("common.loading")} />
      </div>
    );
  }
  if (!session) return <Navigate to={loginPath(location.pathname + location.search + location.hash)} replace />;
  return <Fragment key={session.user.id}>{children}</Fragment>;
}
