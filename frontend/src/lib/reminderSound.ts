/** Сигнал, голос семьи, фраза команды, русская речь (ТЗ 8.7.2, 11.3). */
import { playTone } from "@/elder/games/tone";
import type { ReminderKind } from "@/elder/reminders/reminders";
import type { Language } from "@/i18n";

import { playAudio, speakRussian, stopSpeech } from "./voice";

export type ReminderSoundSource = "voice" | "phrase" | "speech" | "chime" | "unavailable";

export interface ReminderSoundDeps {
  chime: (signal: AbortSignal) => Promise<boolean>;
  playAudio: (src: string) => Promise<boolean>;
  speak: (text: string, signal: AbortSignal) => boolean | Promise<boolean>;
}

const CHIME_NOTE_MS = 250;
const CHIME_MS = 600;
const SPEECH_START_MS = 2_000;
const PHRASES: Record<ReminderKind, string> = {
  medication: "med_time",
  meal: "meal_time",
  water: "water_time",
  gas: "gas_check",
  custom: "generic",
};

function softChime(signal: AbortSignal): Promise<boolean> {
  const first = playTone(0);
  if (!first) return Promise.resolve(false);
  return new Promise((resolve) => {
    let second: ReturnType<typeof playTone>;
    const note = window.setTimeout(() => { second = playTone(3); }, CHIME_NOTE_MS);
    const finish = window.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(true);
    }, CHIME_MS);
    function stop() {
      window.clearTimeout(note);
      window.clearTimeout(finish);
      first?.();
      second?.();
      resolve(false);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

function startSpeech(text: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => finish(false), SPEECH_START_MS);
    function abort() { finish(false); }
    function finish(started: boolean) {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve(started);
    }
    signal.addEventListener("abort", abort, { once: true });
    if (!speakRussian(text, finish)) finish(false);
  });
}

const defaults: ReminderSoundDeps = { chime: softChime, playAudio, speak: startSpeech };
let current: AbortController | undefined;

export async function playReminder(
  { voiceUrl, kind, text, lang }: { voiceUrl: string | null; kind: ReminderKind; text: string; lang: Language },
  deps: ReminderSoundDeps = defaults,
): Promise<ReminderSoundSource | undefined> {
  stopReminder();
  const playback = new AbortController();
  current = playback;
  const { signal } = playback;
  const chimed = await deps.chime(signal);
  if (signal.aborted) return;
  if (voiceUrl && await deps.playAudio(voiceUrl)) return signal.aborted ? undefined : "voice";
  if (signal.aborted) return;
  if (await deps.playAudio(`/audio/${lang}/${PHRASES[kind]}.mp3`)) return signal.aborted ? undefined : "phrase";
  if (signal.aborted) return;
  if (lang === "ru" && await deps.speak(text, signal)) return signal.aborted ? undefined : "speech";
  if (signal.aborted) return;
  return chimed ? "chime" : "unavailable";
}

export function stopReminder(): void {
  if (!current) return;
  current.abort();
  current = undefined;
  stopSpeech();
}
