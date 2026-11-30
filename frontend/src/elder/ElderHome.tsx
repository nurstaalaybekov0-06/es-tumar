import { useTranslation } from "react-i18next";

import { ElderLayout } from "./ElderLayout";
import { BigLink } from "./ui/BigButton";
import { useDeviceMe } from "./useDeviceMe";

/** Главный экран пожилого — каркас задачи 2.7; полный экран по режимам — задача 2.8. */
export function ElderHome() {
  const { t } = useTranslation();
  const me = useDeviceMe();
  return (
    <ElderLayout home>
      <h1 className="text-elder-h font-semibold">{t("elder.greeting", { name: me.data?.display_name ?? "" })}</h1>
      <BigLink to="/app/help" variant="danger">
        {t("elder.help")}
      </BigLink>
    </ElderLayout>
  );
}
