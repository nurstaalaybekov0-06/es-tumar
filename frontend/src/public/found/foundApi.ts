/** Страница нашедшего: загрузка и «Сообщить родным» (ТЗ 8.17.2, 10.1). Без авторизации. */
import { api, type Schemas } from "@/api/client";
import type { Fix } from "@/features/safety/heartbeat";

export type FoundData = Schemas["FoundOut"];
export type FoundLoad = { status: "ok"; data: FoundData } | { status: "invalid" } | { status: "error" };
/** `sent` — с точкой, `sentNoPoint` — без; `limited` — исчерпан лимит; `invalid` — карточку отозвали. */
export type NotifyResult = "sent" | "sentNoPoint" | "invalid" | "limited" | "badPhone" | "failed";

/** Номер экстренной помощи на странице. TODO(QUESTION-19): номера проверить командой (ТЗ 17). */
export const EMERGENCY_PHONE = "103";

export async function loadFound(token: string, signal?: AbortSignal): Promise<FoundLoad> {
  try {
    const { data, response } = await api.GET("/api/public/found/{token}", { params: { path: { token } }, signal });
    if (data) return { status: "ok", data };
    return response.status === 404 ? { status: "invalid" } : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

export function notifyBody(fix: Fix | null, finderPhone: string, message: string): Schemas["FoundNotifyIn"] {
  const body: Schemas["FoundNotifyIn"] = {};
  if (fix) {
    body.lat = fix.lat;
    body.lng = fix.lng;
    if (fix.accuracy !== null) body.accuracy = fix.accuracy;
  }
  if (finderPhone.trim()) body.finder_phone = finderPhone.trim();
  if (message.trim()) body.message = message.trim();
  return body;
}

export async function notifyFamily(token: string, body: Schemas["FoundNotifyIn"]): Promise<NotifyResult> {
  try {
    const { data, response } = await api.POST("/api/public/found/{token}/notify", { params: { path: { token } }, body });
    if (data) return body.lat === undefined ? "sentNoPoint" : "sent";
    if (response.status === 404) return "invalid";
    if (response.status === 429) return "limited";
    if (response.status === 422) return "badPhone";
    return "failed";
  } catch {
    return "failed";
  }
}
