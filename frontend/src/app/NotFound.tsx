import { useTranslation } from "react-i18next";
import { Link } from "react-router";

export function NotFound() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-3xl font-bold">{t("common.notFound")}</h1>
      <Link className="mt-6 inline-block text-lg underline" to="/">
        {t("common.toMain")}
      </Link>
    </main>
  );
}
