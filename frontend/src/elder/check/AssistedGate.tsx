import { useTranslation } from "react-i18next";

import { BigButton, BigLink } from "../ui/BigButton";

/**
 * «С поддержкой» (ТЗ 8.5, 8.16): перед сессией — «Рядом есть родственник?». Занятия можно пройти и самому
 * (`assisted = false`), ежемесячная проверка без родственника недоступна.
 */
export function AssistedGate({ kind, onChoose }: { kind: "daily" | "screening"; onChoose: (assisted: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-elder-h font-semibold">{t("assisted.question")}</h1>
      <BigButton onClick={() => onChoose(true)}>{t("assisted.confirm")}</BigButton>
      {kind === "daily" ? (
        <BigButton variant="neutral" onClick={() => onChoose(false)}>{t("assisted.alone")}</BigButton>
      ) : (
        <>
          <p className="text-elder-lg">{t("assisted.checkNeedsFamily")}</p>
          <BigLink to="/app" variant="neutral">{t("elder.home")}</BigLink>
        </>
      )}
    </section>
  );
}
