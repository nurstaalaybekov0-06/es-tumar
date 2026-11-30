import { useTranslation } from "react-i18next";
import { Link } from "react-router";

export function NotFound() {
  const { t } = useTranslation("common");
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-3xl font-bold">{t("notFound")}</h1>
      <Link className="mt-6 inline-block text-lg underline" to="/">
        {t("toMain")}
      </Link>
    </main>
  );
}
