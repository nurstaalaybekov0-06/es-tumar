/**
 * Сессии и результаты с телефона пожилого (ТЗ 8.5, 10.6). Токен устройства подставляет `deviceAuthMiddleware`.
 * Результаты игр без сети ждут в outbox (ТЗ 5.4) с исходным `client_ts`.
 */
import { api, type Schemas } from "@/api/client";
import type { ClockInput } from "@/features/clock/types";
import { outbox } from "@/lib/outbox";

type GameBody = Schemas["SequenceAttempt"] | Schemas["PairsAttempt"] | Schemas["TrailAttempt"] | Schemas["RecallAttempt"] | Schemas["OrientationAttempt"];
export type ResultGame = GameBody["game"];
/** Результат шага: дневные игры (3.6), вспоминание и ориентация (3.7). */
export interface StepResult {
  metrics: GameBody["metrics"];
  startedAt: Date;
  finishedAt: Date;
}

export async function startSession(body: { kind: "daily" | "screening"; context: Schemas["SessionContext"]; assisted: boolean }): Promise<string> {
  const { data, error } = await api.POST("/api/device/sessions", { body: { ...body, client_ts: new Date().toISOString() } });
  if (error || !data) throw new Error("session-start");
  return data.session_id;
}

export async function finishSession(sessionId: string, steps: Record<string, "done" | "skipped" | "postponed">): Promise<void> {
  const { error } = await api.POST("/api/device/sessions/{session_id}/finish", {
    params: { path: { session_id: sessionId } },
    body: { steps },
  });
  if (error) throw new Error("session-finish");
}

export async function saveGame(game: ResultGame, sessionId: string, result: StepResult): Promise<void> {
  // Метрики собраны по схеме бэкенда; пара `game` + `metrics` задаёт вариант тела.
  const body = {
    game,
    session_id: sessionId,
    started_at: result.startedAt.toISOString(),
    finished_at: result.finishedAt.toISOString(),
    client_ts: result.finishedAt.toISOString(),
    metrics: result.metrics,
  } as GameBody;
  // Без сети или при сбое сервера результат уходит в outbox; отказ сервера (4xx) — ошибка, как раньше.
  if ((await outbox().post({ kind: "game", body })) === "drop") throw new Error("game-save");
}

/** Тест часов (8.1) в проверке. Оценка пожилому не показывается (ТЗ 5.3); без модели цифр сервер отвечает 503. */
export async function saveClock(sessionId: string, input: ClockInput): Promise<void | "skipped"> {
  const { error, response } = await api.POST("/api/device/clock-tests", { body: { ...input, session_id: sessionId } });
  if (response.status === 503 && error && "code" in error && error.code === "RECOGNIZER_UNAVAILABLE") {
    return "skipped"; // QUESTION-14
  }
  if (error) throw new Error("clock-save");
}
