import { useTranslation } from "react-i18next";

/** Временная главная страница каркаса; лендинг и умный редирект — задача 0.4. */
export function Home() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-4xl font-bold">{t("common.appName")}</h1>
      <p className="mt-4 text-lg">{t("common.disclaimer")}</p>
    </main>
  );
}
