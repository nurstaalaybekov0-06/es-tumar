/** Напоминания на телефоне пожилого (ТЗ 8.7.4). */
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api, type Schemas } from "@/api/client";
import { outbox } from "@/lib/outbox";

import { useDeviceSession } from "../useDeviceMe";

export type ReminderEvent = Schemas["DeviceReminderEventOut"] & { markedOnPhone?: boolean };
export type ReminderKind = ReminderEvent["kind"];
export type Gender = Schemas["DeviceMe"]["grammatical_gender"];

export const POLL_MS = 60_000;
export const LOCAL_CHECK_MS = 15_000;
export const NOTIFY_WINDOW_MS = 2 * 60 * 60_000;
export const DISMISS_MS = 10 * 60_000;
export const REPEAT_MS = 2 * 60_000;
export const MAX_PLAYS = 3;
export const CONFIRM_AHEAD_MS = 60 * 60_000;
const SNOOZE_REQUEST_MS = 15_000;

export const KIND_ICONS: Record<ReminderKind, string> = {
  medication: "💊",
  meal: "🍲",
  water: "💧",
  gas: "🔥",
  custom: "🔔",
};

export const todayKey = ["device", "today"] as const;

export function todayQuery(version: number, token: string | null) {
  return queryOptions({
    queryKey: [...todayKey, version],
    queryFn: async ({ signal }): Promise<Schemas["DeviceTodayOut"]> => {
      if (!token) throw new Error("device-today");
      const { data, error } = await api.GET("/api/device/today", {
        headers: { "X-Device-Token": token },
        signal,
      });
      if (error || !data) throw new Error("device-today");
      return data;
    },
    networkMode: "always",
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: true,
  });
}

const marksKey = (version: number) => ["device", "reminder-marks", version] as const;
type Marks = Record<string, string>;

export function useToday(enabled = true) {
  const { token, version } = useDeviceSession();
  const client = useQueryClient();
  const today = useQuery({ ...todayQuery(version, token), enabled: enabled && !!token });
  const marks = useQuery({
    queryKey: marksKey(version),
    queryFn: async (): Promise<Marks> => {
      const queued = token ? await outbox().confirmations(token) : [];
      const stored = queued.flatMap((request) =>
        request.kind === "confirm" && request.body.client_ts ? [[request.eventId, request.body.client_ts]] : []);
      return { ...Object.fromEntries(stored), ...client.getQueryData<Marks>(marksKey(version)) };
    },
    enabled: !!token,
    networkMode: "always",
    refetchInterval: POLL_MS,
  });
  const events = today.data?.events.map((event): ReminderEvent => {
    const mark = marks.data?.[event.id];
    return mark && event.status !== "confirmed"
      ? { ...event, status: "confirmed", confirmed_at: mark, markedOnPhone: true }
      : event;
  });
  const skew = today.data ? Date.parse(today.data.server_time) - today.dataUpdatedAt : 0;
  return { ...today, events, skew, readingMarks: !!token && marks.isPending };
}

export function useReminderClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, LOCAL_CHECK_MS);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, []);
  return now;
}

/** Отметка на телефоне видна сразу и сохраняется поверх устаревшего ответа сервера. */
export function useConfirmReminder() {
  const { token, version } = useDeviceSession();
  const client = useQueryClient();
  return (eventId: string, skew: number) => {
    const key = marksKey(version);
    if (client.getQueryData<Marks>(key)?.[eventId]) return;
    const timestamp = new Date(Date.now() + skew).toISOString();
    client.setQueryData<Marks>(key, (current) => ({ ...current, [eventId]: timestamp }));
    void outbox().post({ kind: "confirm", eventId, body: { client_ts: timestamp } }, token)
      .then((result) => {
        if (result === "sent") void client.invalidateQueries({ queryKey: todayKey });
      })
      .catch(() => undefined);
  };
}

const open = new Set<ReminderEvent["status"]>(["pending", "notified"]);

export function dueEvent(
  events: ReminderEvent[], now: number, dismissed: ReadonlyMap<string, number> = new Map(), localNow = now,
) {
  return events.find((event) => {
    const at = Date.parse(event.scheduled_for);
    const snoozed = event.snoozed_until ? Date.parse(event.snoozed_until) : 0;
    return open.has(event.status) && at <= now && now - at <= NOTIFY_WINDOW_MS
      && snoozed <= now && (dismissed.get(event.id) ?? 0) <= localNow;
  });
}

export function nextEvent(events: ReminderEvent[], now: number) {
  return events.find((event) => open.has(event.status) && Date.parse(event.scheduled_for) > now);
}

export function allDone(events: ReminderEvent[], now: number) {
  return events.length > 0 && events.every((event) =>
    event.status === "confirmed"
    || (event.status !== "missed" && !event.requires_confirmation && Date.parse(event.scheduled_for) <= now));
}

export function canConfirm(event: ReminderEvent, now: number) {
  return event.status !== "confirmed" && event.status !== "skipped"
    && Date.parse(event.scheduled_for) <= now + CONFIRM_AHEAD_MS;
}

export function confirmLabelKey(kind: ReminderKind) {
  return `reminders.confirm.${kind}` as const;
}

export function genderContext(gender: Gender): "male" | "female" | undefined {
  return gender === "m" ? "male" : gender === "f" ? "female" : undefined;
}

export async function snoozeReminder(eventId: string, token: string | null): Promise<void> {
  if (!token) return;
  const { error } = await api.POST("/api/device/reminder-events/{event_id}/snooze", {
    headers: { "X-Device-Token": token },
    params: { path: { event_id: eventId } },
    body: { minutes: 10 },
    signal: AbortSignal.timeout(SNOOZE_REQUEST_MS),
  });
  if (error) throw new Error("reminder-snooze");
}

/** Ушли без ответа или нажали «Позже» без сети. Срок хранится по часам телефона. */
export const dismissed = new Map<string, number>();
