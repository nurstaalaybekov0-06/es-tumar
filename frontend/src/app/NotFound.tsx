import { useTranslation } from "react-i18next";

import { PublicNotice } from "@/public/PublicNotice";

export function NotFound() {
  const { t } = useTranslation();
  return <PublicNotice title={t("common.notFound")} />;
}
