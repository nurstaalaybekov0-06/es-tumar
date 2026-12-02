/** Сообщения дня на телефоне (ТЗ 8.18.1, 8.16.2): озвучка и отметка «прослушано». */
import { api, type Schemas } from "@/api/client";
import type { Language } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";
import { playAudio, speakRussian } from "@/lib/voice";

export type DeviceMessage = Schemas["DeviceMessageOut"];

/** «Простой экран»: автоозвучивание при открытии — не чаще раза в 30 минут (ТЗ 8.16.2). */
export const AUTOPLAY_EVERY_MS = 30 * 60_000;
export const AUTOPLAY_KEY = "es-notes-autoplay-at";

export function dayNotes(messages: readonly DeviceMessage[]): DeviceMessage[] {
  return messages.filter((m) => m.kind === "day_note");
}

export function shouldAutoplay(last: number | null, now: number): boolean {
  // Часы могли уйти назад — тогда не молчим до «будущего» времени.
  return last == null || !Number.isFinite(last) || last > now || now - last >= AUTOPLAY_EVERY_MS;
}

export function readAutoplayAt(): number | null {
  try {
    const raw = localStorage.getItem(AUTOPLAY_KEY);
    return raw == null ? null : Number(raw);
  } catch {
    return null;
  }
}

export function writeAutoplayAt(at: number): void {
  try {
    localStorage.setItem(AUTOPLAY_KEY, String(at));
  } catch {
    // приватный режим — просто без ограничения частоты
  }
}

/** Занять слот автоозвучивания, если с прошлого прошло ≥ 30 минут. */
export function claimAutoplay(now: number = Date.now()): boolean {
  if (!shouldAutoplay(readAutoplayAt(), now)) return false;
  writeAutoplayAt(now);
  return true;
}

/** Можно ли озвучить: голос семьи, иначе русская речь; для кыргызского без записи — только текст. */
export function canListen(note: DeviceMessage, lang: Language): boolean {
  return Boolean(note.voice_url) || (lang === "ru" && Boolean(note.text));
}

function markPlayed(id: string): void {
  const token = deviceToken.read();
  if (!token) return;
  void api
    .POST("/api/device/messages/{message_id}/played", { params: { path: { message_id: id } }, headers: { "X-Device-Token": token } })
    .catch(() => undefined);
}

export async function listen(note: DeviceMessage, lang: Language): Promise<boolean> {
  if (note.voice_url) {
    const played = await playAudio(note.voice_url);
    if (played) markPlayed(note.id);
    return played;
  }
  return lang === "ru" && Boolean(note.text) && speakRussian(note.text ?? "");
}
