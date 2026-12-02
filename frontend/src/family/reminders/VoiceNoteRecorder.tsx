import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useBlobSrc } from "@/lib/useBlobSrc";
import { Button } from "@/ui/Button";

/**
 * Сервер принимает запись строго ≤ 20 с (после перекодирования в AAC длительность чуть растёт),
 * поэтому останавливаем немного раньше, а показываем «из 0:20».
 */
export const VOICE_RECORD_MS = 19_500;
const TICK_MS = 250;
const VOICE_MAX_BYTES = 2 * 1024 * 1024;
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

type RecorderError = "unsupported" | "denied" | "failed" | "tooLarge";
type RecordingSession = {
  media?: MediaStream;
  recorder?: MediaRecorder;
  limit?: number;
  tick?: number;
  onVisibilityChange?: () => void;
};

function release(session: RecordingSession) {
  window.clearTimeout(session.limit);
  window.clearInterval(session.tick);
  if (session.onVisibilityChange) document.removeEventListener("visibilitychange", session.onVisibilityChange);
  session.media?.getTracks().forEach((track) => track.stop());
  session.media = undefined;
}

function detach(recorder: MediaRecorder) {
  recorder.ondataavailable = null;
  recorder.onstop = null;
  recorder.onerror = null;
}

function clock(ms: number): string {
  const seconds = Math.min(20, Math.floor(ms / 1000));
  return `0:${String(seconds).padStart(2, "0")}`;
}

/** Голосовое сообщение семьи (ТЗ 8.7.1): запись в браузере до 20 с, прослушивание, перезапись. */
export function VoiceNoteRecorder({ recording, currentUrl, onChange, onBusyChange, disabled, labelledBy, hint }: {
  recording: Blob | null;
  currentUrl: string | null;
  onChange: (blob: Blob | null) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  labelledBy?: string;
  /** Подсказка над кнопкой; по умолчанию — для напоминаний. */
  hint?: string;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "starting" | "recording" | "stopping">("idle");
  const [error, setError] = useState<RecorderError | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const session = useRef<RecordingSession | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const preview = useBlobSrc(recording);

  useEffect(() => {
    return () => {
      const current = session.current;
      session.current = null;
      if (!current) return;
      const active = current.recorder;
      if (active) detach(active);
      try {
        if (active && active.state !== "inactive") active.stop();
      } catch {
        // Освобождаем поток даже при сбое MediaRecorder.
      } finally {
        release(current);
      }
    };
  }, []);

  function finish(current: RecordingSession, result: Blob | RecorderError) {
    if (session.current !== current) return;
    if (current.recorder) detach(current.recorder);
    release(current);
    session.current = null;
    setState("idle");
    onBusyChange?.(false);
    if (typeof result === "string") setError(result);
    else onChangeRef.current(result);
  }

  async function start() {
    if (disabled || session.current) return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("unsupported");
      return;
    }
    const current: RecordingSession = {};
    session.current = current;
    onBusyChange?.(true);
    setState("starting");
    try {
      current.media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      finish(current, cause instanceof DOMException && (cause.name === "NotAllowedError" || cause.name === "SecurityError") ? "denied" : "failed");
      return;
    }
    if (session.current !== current) {
      release(current);
      return;
    }
    try {
      const mimeType = typeof MediaRecorder.isTypeSupported === "function"
        ? MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
        : undefined;
      const next = new MediaRecorder(current.media, mimeType ? { mimeType } : undefined);
      current.recorder = next;
      const chunks: Blob[] = [];
      next.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      next.onerror = () => finish(current, "failed");
      next.onstop = () => {
        const type = chunks.find((chunk) => chunk.type)?.type || next.mimeType || mimeType || "";
        const baseType = type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
        if (chunks.length === 0 || !MIME_TYPES.includes(baseType)) {
          finish(current, "failed");
          return;
        }
        const blob = new Blob(chunks, { type });
        finish(current, blob.size > VOICE_MAX_BYTES ? "tooLarge" : blob);
      };
      next.start();
    } catch {
      finish(current, "failed");
      return;
    }
    const startedAt = performance.now();
    setElapsed(0);
    setState("recording");
    current.tick = window.setInterval(() => setElapsed(performance.now() - startedAt), TICK_MS);
    current.limit = window.setTimeout(stop, VOICE_RECORD_MS);
    current.onVisibilityChange = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", current.onVisibilityChange);
  }

  function stop() {
    const current = session.current;
    const active = current?.recorder;
    if (!current || !active || active.state === "inactive") return;
    setState("stopping");
    try {
      active.stop();
    } catch {
      finish(current, "failed");
    } finally {
      release(current);
    }
  }

  const busy = state !== "idle";
  return (
    <div className="flex flex-col gap-3" role="group" aria-labelledby={labelledBy}>
      <p className="text-sm text-ink-muted">{hint ?? t("family.reminders.recorder.hint")}</p>
      <p role="status" className={state === "recording" ? "flex items-center gap-2 font-semibold" : "sr-only"}>
        {state === "recording" && (
          <>
            <span className="sr-only">{t("family.reminders.recorder.started")}</span>
            <span aria-hidden="true" className="size-3 rounded-full bg-primary motion-safe:animate-pulse" />
            <span aria-hidden="true">{t("family.reminders.recorder.recording", { elapsed: clock(elapsed) })}</span>
          </>
        )}
      </p>
      {!busy && (
        <>
          {recording ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold">{t("family.reminders.recorder.fresh")}</p>
              <audio ref={preview} controls className="w-full max-w-md" />
            </div>
          ) : currentUrl && (
            <div className="flex flex-col gap-2">
              <p className="text-sm">{t("family.reminders.recorder.current")}</p>
              <audio controls src={currentUrl} preload="none" className="w-full max-w-md" />
            </div>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="compact"
          disabled={disabled}
          aria-disabled={state === "starting" || state === "stopping" || undefined}
          onClick={state === "recording" ? stop : () => void start()}
        >
          {t(state === "recording" || state === "stopping" ? "family.reminders.recorder.stop" : recording || currentUrl ? "family.reminders.recorder.rerecord" : "family.reminders.recorder.record")}
        </Button>
        {!busy && recording && (
          <Button variant="quiet" disabled={disabled} onClick={() => onChange(null)}>
            {t("family.reminders.recorder.discard")}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t(`family.reminders.recorder.${error}`)}</p>}
    </div>
  );
}
