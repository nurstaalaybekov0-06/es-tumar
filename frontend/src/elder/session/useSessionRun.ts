import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";

import type { Schemas } from "@/api/client";

import { finishSession, startSession } from "./api";
import { stepsReport } from "./steps";

/**
 * Состояние одной сессии на телефоне: `session_id`, пройденные шаги и сохранения в полёте.
 * Перед `finish` дожидаемся всех сохранений: в завершённую сессию сервер новые результаты не принимает.
 */
export function useSessionRun(kind: "daily" | "screening") {
  const queryClient = useQueryClient();
  const sessionId = useRef<string | null>(null);
  const starting = useRef(false);
  const finished = useRef(false);
  const pending = useRef<Promise<void>[]>([]);
  const completed = useRef(new Set<string>());
  const failed = useRef(new Set<string>());

  const start = useCallback(
    async (context: Schemas["SessionContext"], assisted: boolean): Promise<string | null> => {
      if (sessionId.current || starting.current) return sessionId.current;
      starting.current = true;
      try {
        sessionId.current = await startSession({ kind, context, assisted });
        return sessionId.current;
      } finally {
        starting.current = false;
      }
    },
    [kind],
  );

  /** Шаг пройден; `save` — отправка его результата (ошибка помечает шаг пропущенным). */
  const complete = useCallback((step: string, save?: (sessionId: string) => Promise<void>) => {
    completed.current.add(step);
    const id = sessionId.current;
    if (!save || !id) return;
    pending.current.push(
      save(id).catch(() => {
        failed.current.add(step);
      }),
    );
  }, []);

  const finish = useCallback(
    async (steps: readonly string[], extra: readonly string[] = []) => {
      const id = sessionId.current;
      if (!id || finished.current) return;
      finished.current = true;
      await Promise.all(pending.current);
      await finishSession(id, stepsReport(steps, completed.current, { extra, failed: failed.current })).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ["device", "me"] });
    },
    [queryClient],
  );

  return { start, complete, finish };
}
