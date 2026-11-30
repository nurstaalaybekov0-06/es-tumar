import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import ky from "./ky.json";
import ru from "./ru.json";

export const LANGUAGES = ["ru", "ky"] as const;
export type Language = (typeof LANGUAGES)[number];

const STORAGE_KEY = "es.lang";

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

function readStoredLanguage(): Language | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isLanguage(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** Язык до входа: сохранённый выбор, иначе язык браузера (ky → ky), иначе русский. */
export function initialLanguage(navigatorLanguages: readonly string[] = navigator.languages ?? []): Language {
  const stored = readStoredLanguage();
  if (stored) return stored;
  return navigatorLanguages.some((l) => l.toLowerCase().startsWith("ky")) ? "ky" : "ru";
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

void i18next.use(initReactI18next).init({
  resources: { ru: { translation: ru }, ky: { translation: ky } },
  lng: initialLanguage(),
  fallbackLng: "ru",
  supportedLngs: LANGUAGES,
  interpolation: { escapeValue: false },
  returnNull: false,
});

syncDocumentLanguage(i18next.language);
i18next.on("languageChanged", syncDocumentLanguage);
