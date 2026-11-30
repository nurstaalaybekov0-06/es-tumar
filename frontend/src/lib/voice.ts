/**
 * Озвучка фраз (ТЗ 5.1, 11.3): записанная фраза `/audio/{lang}/{key}.mp3`, иначе для русского —
 * speechSynthesis (ru-RU), для кыргызского без записи — только текст на экране.
 */
import type { Language } from "@/i18n";

let recording: HTMLAudioElement | undefined;
let playback = 0;

export async function playPhrase(key: string, text: string, lang: Language): Promise<boolean> {
  stopSpeech();
  const request = playback;
  try {
    // Один элемент сохраняет разрешение на звук между этапами.
    recording ??= new Audio();
    const src = `/audio/${lang}/${key}.mp3`;
    if (recording.getAttribute("src") !== src) recording.src = src;
    await recording.play();
    return request === playback;
  } catch {
    // записи нет или автозапуск запрещён — пробуем синтез речи
  }
  if (
    request === playback &&
    lang === "ru" &&
    typeof window !== "undefined" &&
    window.speechSynthesis &&
    typeof SpeechSynthesisUtterance === "function"
  ) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ru-RU";
    utterance.rate = 0.9;
    window.speechSynthesis.speak(utterance);
    return true;
  }
  return false;
}

export function stopSpeech(): void {
  playback += 1;
  if (recording) {
    recording.pause();
    recording.currentTime = 0;
  }
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}

/**
 * Разблокировать звук первым касанием (ТЗ 5.1): браузеры запрещают звук без жеста пользователя.
 * Тот же `Audio`, что и у `playPhrase`, получает разрешение заранее.
 */
export function unlockAudio(): void {
  try {
    recording ??= new Audio();
    recording.muted = true;
    void recording
      .play()
      .catch(() => undefined)
      .finally(() => {
        if (!recording) return;
        recording.pause();
        recording.muted = false;
      });
  } catch {
    // нет Audio (тесты, старый браузер)
  }
}
