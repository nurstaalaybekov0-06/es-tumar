import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import ky from "./ky.json";
import ru from "./ru.json";

export const LANGUAGES = ["ru", "ky"] as const;
export type Language = (typeof LANGUAGES)[number];

const STORAGE_KEY = "es.lang";
const { _review, ...kyTranslations } = ky;

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

export function readStoredLanguage(): Language | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isLanguage(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Язык до входа: сохранённый выбор, первый поддерживаемый язык браузера или русский. */
export function initialLanguage(
  navigatorLanguages: readonly string[] = navigator.languages?.length ? navigator.languages : [navigator.language],
): Language {
  const stored = readStoredLanguage();
  if (stored) return stored;
  return navigatorLanguages.map((language) => language.toLowerCase().split("-")[0]).find(isLanguage) ?? "ru";
}

function syncDocumentLanguage(lang: string): void {
  // ТЗ 13: `lang` у <html> меняется вместе с языком интерфейса.
  document.documentElement.lang = isLanguage(lang) ? lang : "ru";
}

export async function setLanguage(lang: Language): Promise<void> {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // приватный режим браузера — выбор просто не запомнится
  }
  await i18next.changeLanguage(lang);
}

export const i18n = i18next;

i18next.on("languageChanged", syncDocumentLanguage);
void i18next.use(initReactI18next).init({
  resources: { ru, ky: kyTranslations },
  ns: Object.keys(ru),
  defaultNS: "common",
  // Сохраняет полные ключи из ТЗ, например reminders.confirm.medication.
  nsSeparator: ".",
  lng: initialLanguage(),
  fallbackLng: "ru",
  supportedLngs: LANGUAGES,
  interpolation: { escapeValue: false },
  returnNull: false,
});
