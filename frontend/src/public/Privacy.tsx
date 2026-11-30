import { useTranslation } from "react-i18next";
import { Link } from "react-router";

/** Страница «Приватность» — заглушка; полная версия по ТЗ 12 — задача 9.3. */
export function Privacy() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto max-w-2xl px-4 py-6 text-lg">
      <h1 className="text-3xl font-bold">{t("privacy.title")}</h1>
      <p className="mt-4">{t("privacy.draft")}</p>
      <p className="mt-4">{t("common.disclaimer")}</p>
      <Link to="/" className="mt-6 inline-flex min-h-12 items-center font-semibold underline">
        {t("common.toMain")}
      </Link>
    </main>
  );
}
