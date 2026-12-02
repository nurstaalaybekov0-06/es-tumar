/**
 * Озвучка фраз (ТЗ 5.1, 11.3): записанная фраза `/audio/{lang}/{key}.mp3`, иначе для русского —
 * speechSynthesis (ru-RU), для кыргызского без записи — только текст на экране.
 */
import type { Language } from "@/i18n";

import silence from "./audio/silence.wav?inline";

let recording: HTMLAudioElement | undefined;
let playback = 0;
let unlocked = false;

export async function playAudio(src: string): Promise<boolean> {
  stopSpeech();
  const request = playback;
  try {
    // Один элемент сохраняет разрешение на звук между этапами.
    recording ??= new Audio();
    if (recording.getAttribute("src") !== src) recording.src = src;
    await recording.play();
    unlocked = true;
    return request === playback;
  } catch {
    return false;
  }
}

export async function playPhrase(key: string, text: string, lang: Language, { preferSpeech = false } = {}): Promise<boolean> {
  if (preferSpeech && lang === "ru") {
    stopSpeech();
    if (speakRussian(text)) return true;
  }
  const pending = playAudio(`/audio/${lang}/${key}.mp3`);
  const request = playback;
  if (await pending) return true;
  return request === playback && lang === "ru" && speakRussian(text);
}

export function speakRussian(text: string, onStart?: (started: boolean) => void): boolean {
  if (
    typeof window !== "undefined" &&
    window.speechSynthesis &&
    typeof SpeechSynthesisUtterance === "function"
  ) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ru-RU";
    utterance.rate = 0.9;
    if (onStart) {
      utterance.onstart = () => onStart(true);
      utterance.onerror = () => onStart(false);
    }
    try {
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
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
  if (unlocked || (recording && !recording.paused)) return;
  try {
    recording ??= new Audio();
    recording.src = silence;
    void recording
      .play()
      .then(() => { unlocked = true; }, () => undefined);
  } catch {
    // нет Audio (тесты, старый браузер)
  }
}
