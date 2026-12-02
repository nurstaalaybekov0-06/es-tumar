/** Напоминания на телефоне пожилого (ТЗ 8.7.4): события дня, отметка через outbox, «Позже». */
import { queryOptions } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";
import { outbox } from "@/lib/outbox";

export type ReminderEvent = Schemas["DeviceReminderEventOut"];
export type ReminderKind = ReminderEvent["kind"];
export type Gender = Schemas["DeviceMe"]["grammatical_gender"];

export const POLL_MS = 60_000; // `GET /device/today` раз в минуту
export const LOCAL_CHECK_MS = 15_000; // локальная проверка наступления
export const NOTIFY_WINDOW_MS = 2 * 60 * 60_000; // старше — уже не показываем (как планировщик, ТЗ 8.7.3)
export const DISMISS_MS = 10 * 60_000; // ушли «Домой» без ответа — не возвращаем экран 10 минут
export const REPEAT_MS = 2 * 60_000; // повтор звука каждые 2 минуты (ТЗ 8.7.4)
export const MAX_PLAYS = 3;
export const CONFIRM_AHEAD_MS = 60 * 60_000; // как на сервере: заранее — не больше чем за час

export const KIND_ICONS: Record<ReminderKind, string> = {
  medication: "💊",
  meal: "🍲",
  water: "💧",
  gas: "🔥",
  custom: "🔔",
};

export const todayQuery = queryOptions({
  queryKey: ["device", "today"],
  queryFn: async ({ signal }): Promise<Schemas["DeviceTodayOut"]> => {
    const { data, error } = await api.GET("/api/device/today", { signal });
    if (error || !data) throw new Error("device-today");
    return data;
  },
  networkMode: "always",
  refetchInterval: POLL_MS,
  refetchIntervalInBackground: true,
});

const open = new Set<ReminderEvent["status"]>(["pending", "notified"]);

/** Наступившее и ещё не отмеченное событие, которое пора показать (без активного «Позже»). */
export function dueEvent(events: ReminderEvent[], now: number, dismissed: ReadonlyMap<string, number> = new Map()) {
  return events.find((event) => {
    const at = Date.parse(event.scheduled_for);
    const snoozed = event.snoozed_until ? Date.parse(event.snoozed_until) : 0;
    return (
      open.has(event.status) &&
      at <= now &&
      now - at <= NOTIFY_WINDOW_MS &&
      snoozed <= now &&
      (dismissed.get(event.id) ?? 0) <= now
    );
  });
}

/** Следующее ещё не наступившее событие (карточка на главном экране, ТЗ 5.2). */
export function nextEvent(events: ReminderEvent[], now: number) {
  return events.find((event) => open.has(event.status) && Date.parse(event.scheduled_for) > now);
}

/** Все события дня закрыты: отмечены, пропущены или без подтверждения прошли. */
export function allDone(events: ReminderEvent[], now: number) {
  return events.length > 0 && !nextEvent(events, now) && !events.some((e) => open.has(e.status) && e.requires_confirmation);
}

/** Текст кнопки подтверждения по типу и роду (ТЗ 8.7.4): ключ `reminders.confirm.{kind}` с контекстом рода. */
export function confirmLabelKey(kind: ReminderKind) {
  return `reminders.confirm.${kind}` as const;
}

export function genderContext(gender: Gender): "male" | "female" | undefined {
  return gender === "m" ? "male" : gender === "f" ? "female" : undefined;
}

/** «Ичтим ✓»: время нажатия уходит в `client_ts`, без сети запрос ждёт в outbox. */
export async function confirmReminder(eventId: string, pressedAt: Date = new Date()) {
  return outbox().post({ kind: "confirm", eventId, body: { client_ts: pressedAt.toISOString() } });
}

export async function snoozeReminder(eventId: string): Promise<boolean> {
  try {
    const { error } = await api.POST("/api/device/reminder-events/{event_id}/snooze", {
      params: { path: { event_id: eventId } },
      body: { minutes: 10 },
    });
    return !error;
  } catch {
    return false;
  }
}

/** Ушли с экрана без ответа — не возвращать его сразу же (на время работы приложения). */
export const dismissed = new Map<string, number>();
