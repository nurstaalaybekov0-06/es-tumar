/**
 * Озвучка фраз (ТЗ 5.1, 11.3): записанная фраза `/audio/{lang}/{key}.mp3`, иначе для русского —
 * speechSynthesis (ru-RU), для кыргызского без записи — только текст на экране.
 */
import type { Language } from "@/i18n";

export async function playPhrase(key: string, text: string, lang: Language): Promise<boolean> {
  try {
    const audio = new Audio(`/audio/${lang}/${key}.mp3`);
    await audio.play();
    return true;
  } catch {
    // записи нет или автозапуск запрещён — пробуем синтез речи
  }
  if (lang === "ru" && typeof window !== "undefined" && "speechSynthesis" in window) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ru-RU";
    utterance.rate = 0.9;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  }
  return false;
}

export function stopSpeech(): void {
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}
