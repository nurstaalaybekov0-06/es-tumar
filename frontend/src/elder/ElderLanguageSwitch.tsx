import { useTranslation } from "react-i18next";

import { isLanguage, LANGUAGES, setLanguage } from "@/i18n";
import { cn } from "@/ui/cn";

/** «Кыргызча / Русский» на главном экране пожилого: кнопки ≥ 72 px (ТЗ 5.1). */
export function ElderLanguageSwitch() {
  const { t, i18n } = useTranslation();
  const current = isLanguage(i18n.language) ? i18n.language : "ky";
  return (
    <div role="group" aria-label={t("elder.language")} className="grid grid-cols-2 gap-4">
      {[...LANGUAGES].reverse().map((lang) => (
        <button
          key={lang}
          type="button"
          lang={lang}
          aria-pressed={current === lang}
          onClick={() => void setLanguage(lang)}
          className={cn(
            "min-h-control-lg rounded-lg border-2 px-3 text-elder font-semibold motion-safe:transition-colors motion-safe:duration-150",
            current === lang ? "border-primary bg-primary text-on-primary" : "border-ink bg-paper text-ink hover:bg-sage",
          )}
        >
          {t(`common.language.${lang}`)}
        </button>
      ))}
    </div>
  );
}
