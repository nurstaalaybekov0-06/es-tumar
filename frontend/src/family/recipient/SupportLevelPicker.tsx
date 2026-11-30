import { useTranslation } from "react-i18next";

import { ChoiceCards } from "@/ui/ChoiceCards";

import { SUPPORT_LEVELS, type SupportLevel } from "./supportLevels";

/** Режим поддержки (ТЗ 8.16): три карточки — для кого и что изменится на телефоне близкого. */
export function SupportLevelPicker({
  value,
  onChange,
  error,
  showHint = true,
}: {
  value: SupportLevel | null;
  onChange: (value: SupportLevel) => void;
  error?: string | null;
  showHint?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ChoiceCards
      legend={t("family.support.title")}
      hint={showHint ? t("family.support.hint") : undefined}
      name="support_level"
      value={value}
      onChange={onChange}
      columns={3}
      error={error}
      choices={SUPPORT_LEVELS.map((level) => ({
        value: level,
        title: t(`family.support.levels.${level}.title`),
        text: (
          <>
            {t(`family.support.levels.${level}.text`)}
            <span className="mt-2 block text-ink">{t(`family.support.levels.${level}.phone`)}</span>
          </>
        ),
      }))}
    />
  );
}
