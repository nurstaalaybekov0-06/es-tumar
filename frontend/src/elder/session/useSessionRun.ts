import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type { Schemas } from "@/api/client";

import type { WellbeingContext } from "../check/WellbeingCheck";

import { finishSession, startSession } from "./api";
import { stepsReport } from "./steps";

type SaveResult = (sessionId: string) => Promise<void | "skipped">;

class SessionRun {
  private startRequest: Promise<string> | undefined;
  private closing = false;
  private finishRequest: Promise<void> | undefined;
  private completed = new Set<string>();
  private skipped = new Set<string>();
  private failed = new Map<string, SaveResult>();
  private pending: Promise<void>[] = [];

  constructor(
    private readonly kind: "daily" | "screening",
    private readonly refreshMe: () => void,
  ) {}

  start = async (context: Schemas["SessionContext"], assisted: boolean): Promise<boolean> => {
    if (this.startRequest || this.closing) return false;
    this.startRequest = startSession({ kind: this.kind, context, assisted }).then((id) => {
      this.completed.add("wellbeing");
      return id;
    });
    try {
      await this.startRequest;
      return !this.closing;
    } catch (error) {
      this.startRequest = undefined;
      throw error;
    }
  };

  private async save(step: string, write: SaveResult, id: Promise<string>) {
    try {
      if ((await write(await id)) === "skipped") this.skipped.add(step);
      this.failed.delete(step);
    } catch {
      this.failed.set(step, write);
    }
  }

  complete = (step: string, write?: SaveResult): boolean => {
    if (this.closing || this.completed.has(step) || !this.startRequest) return false;
    this.completed.add(step);
    if (write) this.pending.push(this.save(step, write, this.startRequest));
    return true;
  };

  finish = (steps: readonly string[], extra: readonly string[] = []): Promise<void> => {
    const id = this.startRequest;
    if (!id) return Promise.resolve(); // Уход до ответа о самочувствии.
    if (this.finishRequest) return this.finishRequest;
    this.closing = true;
    this.finishRequest = this.close(id, steps, extra);
    return this.finishRequest;
  };

  private async close(id: Promise<string>, steps: readonly string[], extra: readonly string[]) {
    try {
      // Если повторили сохранение после ошибки, сначала повторяем только записи с ошибкой.
      if (this.kind === "screening" && this.pending.length === 0) {
        for (const [step, write] of this.failed) this.pending.push(this.save(step, write, id));
      }
      await Promise.all(this.pending);
      this.pending = [];
      if (this.kind === "screening" && this.failed.size) throw new Error("screening-results");
      const sessionId = await id.catch(() => null);
      if (sessionId) {
        const failed = new Set([...this.failed.keys(), ...this.skipped]);
        await finishSession(sessionId, stepsReport(steps, this.completed, { extra, failed }));
        this.refreshMe();
      }
    } catch (error) {
      this.finishRequest = undefined;
      this.refreshMe();
      throw error;
    }
  }
}

/** Одна сессия и очередь отправок, которая может завершить запись после перехода на другой экран. */
export function useSessionRun(kind: "daily" | "screening") {
  const queryClient = useQueryClient();
  const [run] = useState(() => new SessionRun(
    kind, () => void queryClient.invalidateQueries({ queryKey: ["device", "me"] }),
  ));
  return run;
}

/** За один шаг принимается только один переход, в том числе до следующего рендера. */
export function useSessionStep<S extends string>(steps: readonly S[] | null) {
  const [index, setIndex] = useState(0);
  const current = useRef(0);
  const advance = useCallback(() => {
    if (current.current !== index) return false;
    current.current += 1;
    setIndex(current.current);
    return true;
  }, [index]);
  return { step: steps?.[index], advance };
}

function useRouteActive() {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  return active;
}


export function useSessionStart(start: SessionRun["start"], assisted: boolean, advance: () => void) {
  const active = useRouteActive();
  const busy = useRef(false);
  const [starting, setStarting] = useState(false);
  const [failedContext, setFailedContext] = useState<WellbeingContext | null>(null);

  const begin = async (context: WellbeingContext) => {
    if (busy.current) return;
    busy.current = true;
    setFailedContext(null);
    setStarting(true);
    try {
      if (await start(context, assisted) && active.current) advance();
    } catch {
      if (active.current) setFailedContext(context);
    } finally {
      busy.current = false;
      if (active.current) setStarting(false);
    }
  };

  return { begin, starting, failedContext };
}
