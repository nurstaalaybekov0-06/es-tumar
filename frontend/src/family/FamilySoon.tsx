import { useTranslation } from "react-i18next";

import { ButtonLink } from "@/ui/Button";

/** Разделы кабинета следующих задач (мастер — 2.6, обзор — 3.10). */
export function FamilySoon() {
  const { t } = useTranslation();
  return (
    <section className="max-w-prose">
      <h1 className="font-display text-2xl font-semibold">{t("family.title")}</h1>
      <p className="mt-3 text-lg">{t("common.soon")}</p>
      <ButtonLink to="/family" className="mt-6">
        {t("family.nav.recipients")}
      </ButtonLink>
    </section>
  );
}
