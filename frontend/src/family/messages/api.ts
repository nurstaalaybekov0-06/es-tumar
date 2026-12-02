/** Сообщения дня в кабинете (ТЗ 8.18.1, 10.3). */
import { queryOptions } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";
import { ApiFailure } from "@/family/reminders/api";

export type FamilyMessage = Schemas["MessageOut"];

export function messagesKey(rid: string) {
  return ["messages", rid] as const;
}

export function messagesQuery(rid: string) {
  return queryOptions({
    queryKey: messagesKey(rid),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/messages", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("messages");
      return data;
    },
  });
}

function failure(response: Response, error: unknown): ApiFailure {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  return new ApiFailure(response.status, code);
}

/** Сообщение дня: multipart (`kind`, `text`, `show_until?`, `voice?`). */
export async function sendDayNote(rid: string, note: { text: string; showUntil: Date | null; voice: Blob | null; voiceName: string }): Promise<FamilyMessage> {
  const form = new FormData();
  form.append("kind", "day_note");
  form.append("text", note.text);
  if (note.showUntil) form.append("show_until", note.showUntil.toISOString());
  if (note.voice) form.append("voice", note.voice, note.voiceName);
  const { data, error, response } = await api.POST("/api/recipients/{rid}/messages", {
    params: { path: { rid } },
    body: { kind: "day_note" },
    bodySerializer: () => form,
  });
  if (error || !data) throw failure(response, error);
  return data;
}

export async function deleteMessage(id: string): Promise<void> {
  const { error, response } = await api.DELETE("/api/messages/{message_id}", { params: { path: { message_id: id } } });
  if (error || !response.ok) throw failure(response, error);
}
