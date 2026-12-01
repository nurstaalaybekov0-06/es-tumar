import { useTranslation } from "react-i18next";

import { BigButton } from "../ui/BigButton";
import { SpokenHeading } from "./SpokenHeading";

/**
 * «С поддержкой» (ТЗ 8.5, 8.16): перед сессией — «Рядом есть родственник?». Занятия можно пройти и самому
 * (`assisted = false`), ежемесячная проверка без родственника недоступна.
 */
export function AssistedGate({ kind, onChoose }: { kind: "daily" | "screening"; onChoose: (assisted: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-4">
      <SpokenHeading phrase="assisted" text={t("assisted.question")} />
      <BigButton onClick={() => onChoose(true)}>{t("assisted.confirm")}</BigButton>
      {kind === "daily" ? (
        <BigButton variant="neutral" onClick={() => onChoose(false)}>{t("assisted.alone")}</BigButton>
      ) : (
        <p className="text-elder-lg">{t("assisted.checkNeedsFamily")}</p>
      )}
    </section>
  );
}
