/** Напоминания в кабинете: запросы к API (ТЗ 8.7.1, 8.7.5, 10.3). */
import { queryOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";
import { overviewKey } from "@/family/recipient/useRecipientData";

import type { toBody } from "./form";

export type Reminder = Schemas["ReminderOut"];
export type ReminderEvent = Schemas["ReminderEventOut"];
export type ReminderEvents = Schemas["ReminderEventsOut"];
type Overview = Schemas["OverviewOut"];

const DAY_MS = 24 * 60 * 60_000;
/** История — 14 местных дней; берём с запасом на разницу поясов семьи и подопечного. */
export const HISTORY_DAYS = 14;
const EVENTS_PAST_MS = (HISTORY_DAYS + 1) * DAY_MS;
const EVENTS_AHEAD_MS = 2 * DAY_MS;
/** Как `CONFIRM_AHEAD` на сервере: раньше чем за час отметить нельзя (409). */
export const CONFIRM_AHEAD_MS = 60 * 60_000;

/** Ошибка API с машинным кодом (`ErrorResponse.code`) и HTTP-статусом. */
export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

function failure(response: Response, error: unknown): ApiFailure {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  return new ApiFailure(response.status, code);
}

export function remindersKey(rid: string) {
  return ["reminders", rid] as const;
}

export function reminderEventsKey(rid: string) {
  return ["reminder-events", rid] as const;
}

export function remindersQuery(rid: string) {
  return queryOptions({
    queryKey: remindersKey(rid),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/reminders", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("reminders");
      return data;
    },
  });
}

export function reminderEventsQuery(rid: string) {
  return queryOptions({
    queryKey: reminderEventsKey(rid),
    queryFn: async ({ signal }) => {
      const now = Date.now();
      const { data, error } = await api.GET("/api/recipients/{rid}/reminder-events", {
        params: {
          path: { rid },
          query: { from: new Date(now - EVENTS_PAST_MS).toISOString(), to: new Date(now + EVENTS_AHEAD_MS).toISOString() },
        },
        signal,
      });
      if (error || !data) throw new Error("reminder-events");
      return data;
    },
  });
}

export async function createReminder(rid: string, body: ReturnType<typeof toBody>): Promise<Reminder> {
  const { data, error, response } = await api.POST("/api/recipients/{rid}/reminders", { params: { path: { rid } }, body });
  if (error || !data) throw failure(response, error);
  return data;
}

/** Частичное изменение, например «Приостановить» (`active`). */
export async function patchReminder(id: string, body: Schemas["ReminderPatch"]): Promise<Reminder> {
  const { data, error, response } = await api.PATCH("/api/reminders/{reminder_id}", { params: { path: { reminder_id: id } }, body });
  if (error || !data) throw failure(response, error);
  return data;
}

/** Фото или голос (multipart, поле `file`). Тип тела в схеме — строка, поэтому FormData передаём как есть. */
export async function uploadMedia(id: string, what: "photo" | "voice", file: Blob, filename: string): Promise<Reminder> {
  const form = new FormData();
  form.append("file", file, filename);
  const options = {
    params: { path: { reminder_id: id } },
    body: { file: "" },
    bodySerializer: () => form,
  };
  const { data, error, response } = what === "photo"
    ? await api.POST("/api/reminders/{reminder_id}/photo", options)
    : await api.POST("/api/reminders/{reminder_id}/voice", options);
  if (error || !data) throw failure(response, error);
  return data;
}

/** Имя файла записи по её типу: сервер выбирает разборщик по MIME, имя — для читаемости. */
export function voiceFilename(blob: Blob): string {
  const type = blob.type.split(";", 1)[0];
  return `voice.${type === "audio/mp4" ? "m4a" : type === "audio/ogg" ? "ogg" : "webm"}`;
}

export async function deleteReminder(id: string): Promise<void> {
  const { error, response } = await api.DELETE("/api/reminders/{reminder_id}", { params: { path: { reminder_id: id } } });
  if (error || !response.ok) throw failure(response, error);
}

export async function refreshAfterReminderChange(client: QueryClient, rid: string, change: Reminder | { deletedId: string }) {
  const keys = [remindersKey(rid), reminderEventsKey(rid), overviewKey(rid)];
  await Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })));
  if ("deletedId" in change) {
    const { deletedId } = change;
    const eventIds = new Set(client.getQueryData<ReminderEvents>(reminderEventsKey(rid))?.events
      .filter((event) => event.reminder_id === deletedId).map((event) => event.id));
    client.setQueryData<Reminder[]>(remindersKey(rid), (list) => list?.filter((reminder) => reminder.id !== deletedId));
    client.setQueryData<ReminderEvents>(reminderEventsKey(rid), (view) =>
      view && { ...view, events: view.events.filter((event) => event.reminder_id !== deletedId) },
    );
    client.setQueriesData<Overview>({ queryKey: overviewKey(rid) }, (view) =>
      view && { ...view, medication: { ...view.medication, today: view.medication.today.filter((event) => !eventIds.has(event.id)) } },
    );
  } else {
    client.setQueryData<Reminder[]>(remindersKey(rid), (list) => [
      ...(list ?? []).filter((reminder) => reminder.id !== change.id),
      change,
    ].sort((a, b) => Number(b.active) - Number(a.active) || (a.times[0] ?? "").localeCompare(b.times[0] ?? "") || a.created_at.localeCompare(b.created_at)));
  }
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
}

/** Можно ли отметить вручную: не отмечено и уже наступило (или наступит в ближайший час). */
export function canConfirm(event: { status: ReminderEvent["status"]; scheduled_for: string }, now: number = Date.now()): boolean {
  return event.status !== "confirmed" && new Date(event.scheduled_for).getTime() <= now + CONFIRM_AHEAD_MS;
}

/** «Отметить вручную» (ТЗ 8.7.5): `confirmed_by = family`; обновляет историю и карточку лекарств на обзоре. */
export function useConfirmEvent(rid: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (eventId: string) => {
      const { data, error, response } = await api.POST("/api/reminder-events/{event_id}/confirm", {
        params: { path: { event_id: eventId } },
      });
      if (error || !data) throw failure(response, error);
      return data;
    },
    onSuccess: async (event) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: reminderEventsKey(rid) }),
        queryClient.cancelQueries({ queryKey: overviewKey(rid) }),
      ]);
      queryClient.setQueriesData<ReminderEvents>({ queryKey: reminderEventsKey(rid) }, (view) =>
        view && { ...view, events: view.events.map((e) => (e.id === event.id ? event : e)) },
      );
      queryClient.setQueriesData<Overview>({ queryKey: overviewKey(rid) }, (view) =>
        view && {
          ...view,
          medication: {
            ...view.medication,
            today: view.medication.today.map((e) => (e.id === event.id ? { ...e, status: event.status } : e)),
          },
        },
      );
      // Процент соблюдения считает сервер — перечитываем в фоне.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: reminderEventsKey(rid) }),
        queryClient.invalidateQueries({ queryKey: overviewKey(rid) }),
      ]);
    },
  });
}
