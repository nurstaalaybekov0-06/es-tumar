import { useTranslation } from "react-i18next";

import { ElderLayout } from "./ElderLayout";

export function ElderSoon() {
  const { t } = useTranslation();
  return (
    <ElderLayout>
      <p className="text-elder-lg">{t("elder.soon")}</p>
    </ElderLayout>
  );
}
