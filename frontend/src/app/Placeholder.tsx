import { useTranslation } from "react-i18next";
import { useMatch } from "react-router";

import { PublicNotice } from "@/public/PublicNotice";

/** Временная страница для разделов следующих задач (вход семьи, телефон пожилого). */
export function Placeholder() {
  const { t } = useTranslation();
  const isLogin = useMatch("/auth/login");
  return isLogin
    ? <PublicNotice title={t("auth.loginTitle")} message={t("common.soon")} />
    : <PublicNotice title={t("common.soon")} />;
}
