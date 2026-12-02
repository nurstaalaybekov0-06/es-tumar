/** Отправка SOS и падения (ТЗ 8.9.1, 8.9.3, 5.4): без сети — сразу кнопки звонка, запрос остаётся в outbox. */
import type { Schemas } from "@/api/client";

import type { Fix } from "./heartbeat";

export type SosKind = Schemas["SosIn"]["kind"];
export type FallResponse = Schemas["FallIn"]["response"];
export type SosPhase = "sending" | "sent" | "offline" | "failed";

export interface AlarmDeps<Body> {
  now: () => Date;
  online: () => boolean;
  locate: () => Promise<Fix | null>;
  /** Отправка через outbox: `queued` — сети нет, запрос уйдёт позже; `drop` — сервер отказал. */
  post: (body: Body) => Promise<"sent" | "queued" | "drop">;
  onPhase: (phase: SosPhase) => void;
}

export type SosDeps = AlarmDeps<Schemas["SosIn"]>;
export type FallDeps = AlarmDeps<Schemas["FallIn"]>;

function point(fix: Fix | null) {
  if (!fix) return {};
  return fix.accuracy === null ? { lat: fix.lat, lng: fix.lng } : { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy };
}

export function sosBody(kind: SosKind, fix: Fix | null, tappedAt: Date): Schemas["SosIn"] {
  return { kind, client_ts: tappedAt.toISOString(), ...point(fix) };
}

export function fallBody(response: FallResponse, peakG: number, fix: Fix | null, at: Date): Schemas["FallIn"] {
  return { response, peak_g: Math.round(peakG * 100) / 100, client_ts: at.toISOString(), ...point(fix) };
}

/** Сначала экран (без сети — сразу офлайн), потом точка (до 10 с), потом отправка. */
export async function sendAlarm<Body>(build: (fix: Fix | null, at: Date) => Body, deps: AlarmDeps<Body>): Promise<SosPhase> {
  const at = deps.now(); // время нажатия, а не конца поиска точки
  deps.onPhase(deps.online() ? "sending" : "offline");
  const fix = await deps.locate();
  let result: "sent" | "queued" | "drop";
  try {
    result = await deps.post(build(fix, at));
  } catch {
    result = "queued";
  }
  const phase: SosPhase = result === "sent" ? "sent" : result === "drop" ? "failed" : "offline";
  deps.onPhase(phase);
  return phase;
}

export function sendSos(kind: SosKind, deps: SosDeps): Promise<SosPhase> {
  return sendAlarm((fix, at) => sosBody(kind, fix, at), deps);
}

export function sendFall(response: FallResponse, peakG: number, deps: FallDeps): Promise<SosPhase> {
  return sendAlarm((fix, at) => fallBody(response, peakG, fix, at), deps);
}
