import { useTranslation } from "react-i18next";

import { PublicLayout } from "@/public/PublicLayout";
import { ButtonLink } from "@/ui/Button";

/** Временная страница для разделов следующих задач (вход семьи, телефон пожилого). */
export function Placeholder() {
  const { t } = useTranslation();
  return (
    <PublicLayout>
      <section className="py-10">
        <p className="max-w-prose text-xl">{t("common.soon")}</p>
        <ButtonLink to="/" variant="secondary" className="mt-8">
          {t("common.toMain")}
        </ButtonLink>
      </section>
    </PublicLayout>
  );
}
