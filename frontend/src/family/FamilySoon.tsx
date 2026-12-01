import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { ButtonLink } from "@/ui/Button";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Разделы кабинета следующих задач (обзор — 3.10); у близкого уже есть настройки. */
export function FamilySoon() {
  const { t } = useTranslation();
  const params = useParams();
  const rid = params.rid ?? (params["*"] ?? "").split("/")[0] ?? "";
  return (
    <section className="max-w-prose">
      <h1 className="font-display text-2xl font-semibold">{t("family.title")}</h1>
      <p className="mt-3 text-lg">{t("common.soon")}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        {UUID.test(rid) && <ButtonLink to={`/family/${rid}/settings`}>{t("family.settings.title")}</ButtonLink>}
        <ButtonLink to="/family" variant={UUID.test(rid) ? "secondary" : "primary"}>
          {t("family.nav.recipients")}
        </ButtonLink>
      </div>
    </section>
  );
}
