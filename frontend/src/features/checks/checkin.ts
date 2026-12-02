import { localClock, localIsoDate } from "@/elder/home/time";

import { checkinConfig } from "./checkinConfig";

/** «HH:MM» или «HH:MM:SS» → минуты от полуночи; неразборчивое время — `null`. */
export function minutesOf(value: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

function localMinutes(at: Date, zone: string): number {
  const { hour, minute } = localClock(at, zone);
  return hour * 60 + minute;
}

const MORNING = minutesOf(checkinConfig.morningStart) ?? 0;

export type CheckinCardInput = {
  now: Date;
  zone: string;
  enabled: boolean;
  /** `checkin_deadline` из профиля, местное время подопечного. */
  deadline: string;
  /** `checked_in_today` из `/device/me` — верен на момент `profileAt`. */
  checkedInToday: boolean;
  /** Когда загружен профиль: признак до 05:00 относится ко вчерашнему утру. */
  profileAt?: Date;
  /** Местная дата последнего нажатия на этом телефоне (нажатие могло ещё не дойти до сервера). */
  tappedOn?: string | null;
};

/** Карточка «Доброе утро! Всё хорошо?» видна с 05:00 до срока, пока сегодня нет отметки (ТЗ 5.2, 8.19). */
export function checkinCardVisible({ now, zone, enabled, deadline, checkedInToday, profileAt, tappedOn }: CheckinCardInput): boolean {
  if (!enabled) return false;
  const until = minutesOf(deadline);
  const minutes = localMinutes(now, zone);
  if (until === null || minutes < MORNING || minutes >= until) return false;
  const today = localIsoDate(now, zone);
  if (tappedOn === today) return false;
  const profileFresh = !profileAt || (localIsoDate(profileAt, zone) === today && localMinutes(profileAt, zone) >= MORNING);
  return !(checkedInToday && profileFresh);
}

const TAPPED_KEY = (recipientId: string) => `es.checkin.${recipientId}`;

export function readTappedOn(recipientId: string): string | null {
  try {
    return localStorage.getItem(TAPPED_KEY(recipientId));
  } catch {
    return null;
  }
}

export function rememberTap(recipientId: string, day: string): void {
  try {
    localStorage.setItem(TAPPED_KEY(recipientId), day);
  } catch {
    // Приватный режим: карточка скроется до перезагрузки, отметка всё равно в outbox.
  }
}
