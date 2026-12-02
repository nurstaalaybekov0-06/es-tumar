/**
 * Звук напоминания (ТЗ 8.7.2): сначала мягкий сигнал, затем по приоритету —
 * голос семьи → записанная фраза `/audio/{lang}/reminder_{kind}.mp3` → speechSynthesis (только ru) → только сигнал.
 */
import { playTone } from "@/elder/games/tone";
import type { Language } from "@/i18n";

import { playAudio, speakRussian, stopSpeech } from "./voice";

export type ReminderSoundSource = "voice" | "phrase" | "speech" | "chime";

export interface ReminderSoundDeps {
  chime: () => Promise<void>;
  playAudio: (src: string) => Promise<boolean>;
  speak: (text: string) => boolean;
}

const CHIME_MS = 600;

async function softChime(): Promise<void> {
  playTone(0);
  window.setTimeout(() => playTone(3), 250);
  await new Promise((resolve) => window.setTimeout(resolve, CHIME_MS));
}

const defaults: ReminderSoundDeps = { chime: softChime, playAudio, speak: speakRussian };

/** Проиграть напоминание; `text` — что сказать голосом, если записи нет. Возвращает сработавший источник. */
export async function playReminder(
  { voiceUrl, kind, text, lang }: { voiceUrl: string | null; kind: string; text: string; lang: Language },
  deps: ReminderSoundDeps = defaults,
): Promise<ReminderSoundSource> {
  await deps.chime();
  if (voiceUrl && (await deps.playAudio(voiceUrl))) return "voice";
  if (await deps.playAudio(`/audio/${lang}/reminder_${kind}.mp3`)) return "phrase";
  if (lang === "ru" && deps.speak(text)) return "speech";
  return "chime";
}

export function stopReminder(): void {
  stopSpeech();
}
