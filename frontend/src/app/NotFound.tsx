import { useTranslation } from "react-i18next";

import { PublicLayout } from "@/public/PublicLayout";
import { ButtonLink } from "@/ui/Button";

export function NotFound() {
  const { t } = useTranslation();
  return (
    <PublicLayout>
      <section className="py-10">
        <h1 className="font-display text-3xl font-semibold">{t("common.notFound")}</h1>
        <ButtonLink to="/" className="mt-8">
          {t("common.toMain")}
        </ButtonLink>
      </section>
    </PublicLayout>
  );
}
