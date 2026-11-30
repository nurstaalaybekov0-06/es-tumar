import { useTranslation } from "react-i18next";
import { Link } from "react-router";

/** Временная страница для разделов следующих задач (тест часов, вход семьи, телефон пожилого). */
export function Placeholder() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto max-w-xl px-4 py-6 text-lg">
      <h1 className="text-3xl font-bold">{t("common.appName")}</h1>
      <p className="mt-4">{t("common.soon")}</p>
      <Link to="/" className="mt-6 inline-block font-semibold underline">
        {t("common.toMain")}
      </Link>
    </main>
  );
}
