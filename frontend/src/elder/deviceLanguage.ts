import { isLanguage, type Language } from "@/i18n";

const key = (recipientId: string) => `es.elder.lang.${recipientId}`;

export function readElderLanguage(recipientId: string): Language | null {
  try {
    const lang = localStorage.getItem(key(recipientId));
    return isLanguage(lang) ? lang : null;
  } catch {
    return null;
  }
}

export function rememberElderLanguage(recipientId: string, lang: Language): void {
  try {
    localStorage.setItem(key(recipientId), lang);
  } catch {
    // Язык переключится и при недоступном хранилище.
  }
}
