import { useTranslation } from "react-i18next";

import { LANGUAGES, isLanguage, setLanguage } from "@/i18n";

/** Переключатель «Кыргызча / Русский». Текущий язык отмечен `aria-pressed`. */
export function LanguageSwitch({ className = "" }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const current = isLanguage(i18n.language) ? i18n.language : "ru";
  return (
    <div role="group" aria-label={t("landing.languageLabel")} className={`flex gap-2 ${className}`}>
      {[...LANGUAGES].reverse().map((lang) => (
        <button
          key={lang}
          type="button"
          lang={lang}
          aria-pressed={current === lang}
          onClick={() => void setLanguage(lang)}
          className={`min-h-12 rounded-full border-2 px-4 text-base font-semibold ${
            current === lang ? "border-primary bg-primary text-primary-ink" : "border-ink bg-paper text-ink"
          }`}
        >
          {t(`common.language.${lang}`)}
        </button>
      ))}
    </div>
  );
}
