/** Отправка SOS (ТЗ 8.9.1, 5.4): без сети — сразу кнопки звонка, запрос остаётся в outbox. */
import type { Schemas } from "@/api/client";

import type { Fix } from "./heartbeat";

export type SosKind = Schemas["SosIn"]["kind"];
export type SosPhase = "sending" | "sent" | "offline" | "failed";

export interface SosDeps {
  now: () => Date;
  online: () => boolean;
  locate: () => Promise<Fix | null>;
  /** Отправка через outbox: `queued` — сети нет, запрос уйдёт позже; `drop` — сервер отказал. */
  post: (body: Schemas["SosIn"]) => Promise<"sent" | "queued" | "drop">;
  onPhase: (phase: SosPhase) => void;
}

export function sosBody(kind: SosKind, fix: Fix | null, tappedAt: Date): Schemas["SosIn"] {
  const body: Schemas["SosIn"] = { kind, client_ts: tappedAt.toISOString() };
  if (fix) {
    body.lat = fix.lat;
    body.lng = fix.lng;
    if (fix.accuracy !== null) body.accuracy = fix.accuracy;
  }
  return body;
}

export async function sendSos(kind: SosKind, deps: SosDeps): Promise<SosPhase> {
  const tappedAt = deps.now(); // время нажатия, а не конца поиска точки
  let phase: SosPhase = deps.online() ? "sending" : "offline";
  deps.onPhase(phase);
  const fix = await deps.locate();
  let result: "sent" | "queued" | "drop";
  try {
    result = await deps.post(sosBody(kind, fix, tappedAt));
  } catch {
    result = "queued";
  }
  phase = result === "sent" ? "sent" : result === "drop" ? "failed" : "offline";
  deps.onPhase(phase);
  return phase;
}
