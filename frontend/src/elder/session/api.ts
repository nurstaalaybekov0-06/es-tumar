/**
 * Сессии и результаты с телефона пожилого (ТЗ 8.5, 10.6). Токен устройства подставляет `deviceAuthMiddleware`.
 * Результаты игр без сети ждут в outbox (ТЗ 5.4) с исходным `client_ts`.
 */
import { api, type Schemas } from "@/api/client";
import type { ClockInput } from "@/features/clock/types";
import { deviceToken } from "@/lib/deviceToken";
import { outbox } from "@/lib/outbox";

type GameBody = Schemas["SequenceAttempt"] | Schemas["PairsAttempt"] | Schemas["TrailAttempt"] | Schemas["RecallAttempt"] | Schemas["OrientationAttempt"];
export type ResultGame = GameBody["game"];
/** Результат шага: дневные игры (3.6), вспоминание и ориентация (3.7). */
export interface StepResult {
  metrics: GameBody["metrics"];
  startedAt: Date;
  finishedAt: Date;
}

export async function startSession(body: { kind: "daily" | "screening"; context: Schemas["SessionContext"]; assisted: boolean }, token: string): Promise<string> {
  if (deviceToken.read() !== token) throw new Error("session-device");
  const { data, error } = await api.POST("/api/device/sessions", { headers: { "X-Device-Token": token }, body: { ...body, client_ts: new Date().toISOString() } });
  if (error || !data) throw new Error("session-start");
  return data.session_id;
}

export async function finishSession(
  sessionId: string,
  steps: Record<string, "done" | "skipped" | "postponed">,
  token: string,
  queuedResults: boolean,
): Promise<void> {
  if (deviceToken.read() !== token) return;
  const body = { steps };
  if (!queuedResults) {
    // При отказе сервера сохраняем существующую возможность повторить завершение вручную.
    const reply = await api.POST("/api/device/sessions/{session_id}/finish", {
      headers: { "X-Device-Token": token },
      params: { path: { session_id: sessionId } },
      body,
    }).catch(() => null);
    if (reply) {
      if (reply.error) throw new Error("session-finish");
      return;
    }
  }
  // Офлайн-завершение ждёт после отложенных результатов той же сессии.
  if ((await outbox().post({ kind: "finishSession", sessionId, body }, token)) === "drop") {
    throw new Error("session-finish");
  }
}

export async function saveGame(game: ResultGame, sessionId: string, result: StepResult, token: string): Promise<void | "queued"> {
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
  const outcome = await outbox().post({ kind: "game", body }, token);
  if (outcome === "drop") throw new Error("game-save");
  if (outcome === "queued") return outcome;
}

/** Тест часов (8.1) в проверке. Оценка пожилому не показывается (ТЗ 5.3); без модели цифр сервер отвечает 503. */
export async function saveClock(sessionId: string, input: ClockInput, token: string): Promise<void | "skipped"> {
  if (deviceToken.read() !== token) throw new Error("session-device");
  const { error, response } = await api.POST("/api/device/clock-tests", { headers: { "X-Device-Token": token }, body: { ...input, session_id: sessionId } });
  if (response.status === 503 && error && "code" in error && error.code === "RECOGNIZER_UNAVAILABLE") {
    return "skipped"; // QUESTION-14
  }
  if (error) throw new Error("clock-save");
}
