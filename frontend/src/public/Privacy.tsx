import { useTranslation } from "react-i18next";

import { PublicNotice } from "./PublicNotice";

/** Страница «Приватность» — заглушка; полная версия по ТЗ 12 — задача 9.3. */
export function Privacy() {
  const { t } = useTranslation();
  return (
    <PublicNotice title={t("privacy.title")} message={t("privacy.draft")} showPrivacyLink={false} />
  );
}
