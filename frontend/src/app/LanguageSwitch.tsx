import { useTranslation } from "react-i18next";

import { LANGUAGES, isLanguage, setLanguage } from "@/i18n";
import { cn } from "@/ui/cn";

/** Переключатель «Кыргызча / Русский» — сегментированный, текущий язык отмечен `aria-pressed`. */
export function LanguageSwitch({ className = "" }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const current = isLanguage(i18n.language) ? i18n.language : "ru";
  return (
    <div
      role="group"
      aria-label={t("landing.languageLabel")}
      className={cn("inline-flex rounded-full border border-line bg-paper p-1", className)}
    >
      {[...LANGUAGES].reverse().map((lang) => (
        <button
          key={lang}
          type="button"
          lang={lang}
          aria-pressed={current === lang}
          onClick={() => void setLanguage(lang)}
          className={cn(
            "min-h-control-small rounded-full px-4 text-sm font-semibold motion-safe:transition-colors motion-safe:duration-150",
            current === lang ? "bg-primary text-on-primary hover:bg-primary-hover" : "text-ink hover:bg-primary-soft",
          )}
        >
          {t(`common.language.${lang}`)}
        </button>
      ))}
    </div>
  );
}
