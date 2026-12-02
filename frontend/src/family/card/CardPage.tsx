import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { CardWorkspace } from "./CardWorkspace";

/** `/family/:rid/card` — карточка «Если я потерялся» (ТЗ 6.1, 8.17). */
export function CardPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-display text-2xl font-semibold">{t("family.card.title")}</h1>
        <p className="max-w-prose text-ink-muted">{t("family.card.lead")}</p>
      </div>
      <CardWorkspace rid={rid} />
    </div>
  );
}
