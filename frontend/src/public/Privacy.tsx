import { useTranslation } from "react-i18next";

import { ButtonLink } from "@/ui/Button";

import { PublicLayout } from "./PublicLayout";

/** Страница «Приватность» — заглушка; полная версия по ТЗ 12 — задача 9.3. */
export function Privacy() {
  const { t } = useTranslation();
  return (
    <PublicLayout>
      <article className="max-w-prose py-6">
        <h1 className="font-display text-3xl font-semibold">{t("privacy.title")}</h1>
        <p className="mt-6 text-lg">{t("privacy.draft")}</p>
        <ButtonLink to="/" variant="secondary" className="mt-8">
          {t("common.toMain")}
        </ButtonLink>
      </article>
    </PublicLayout>
  );
}
