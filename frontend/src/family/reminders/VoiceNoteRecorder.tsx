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
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

type RecorderError = "unsupported" | "denied" | "failed";

function pickMime(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

function clock(ms: number): string {
  const seconds = Math.min(20, Math.floor(ms / 1000));
  return `0:${String(seconds).padStart(2, "0")}`;
}

/** Голосовое сообщение семьи (ТЗ 8.7.1): запись в браузере до 20 с, прослушивание, перезапись. */
export function VoiceNoteRecorder({ recording, currentUrl, onChange, disabled, labelledBy }: {
  recording: Blob | null;
  currentUrl: string | null;
  onChange: (blob: Blob | null) => void;
  disabled?: boolean;
  labelledBy?: string;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "starting" | "recording">("idle");
  const [error, setError] = useState<RecorderError | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timers = useRef<{ limit?: number; tick?: number }>({});
  const mounted = useRef(true);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const preview = useBlobSrc(recording);

  function release() {
    window.clearTimeout(timers.current.limit);
    window.clearInterval(timers.current.tick);
    timers.current = {};
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const active = recorder.current;
      if (active) {
        active.ondataavailable = null;
        active.onstop = null;
        if (active.state !== "inactive") active.stop();
      }
      release();
    };
  }, []);

  async function start() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("unsupported");
      return;
    }
    setState("starting");
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      if (!mounted.current) return;
      setState("idle");
      setError(cause instanceof DOMException && (cause.name === "NotAllowedError" || cause.name === "SecurityError") ? "denied" : "failed");
      return;
    }
    if (!mounted.current) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream.current = media;
    const chunks: Blob[] = [];
    let next: MediaRecorder;
    try {
      const mimeType = pickMime();
      next = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
    } catch {
      release();
      setState("idle");
      setError("failed");
      return;
    }
    next.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    next.onstop = () => {
      release();
      recorder.current = null;
      setState("idle");
      const type = next.mimeType || chunks[0]?.type;
      if (chunks.length === 0) {
        setError("failed");
        return;
      }
      onChangeRef.current(new Blob(chunks, { type: type || "audio/webm" }));
    };
    recorder.current = next;
    next.start();
    const startedAt = Date.now();
    setElapsed(0);
    setState("recording");
    timers.current.tick = window.setInterval(() => setElapsed(Date.now() - startedAt), TICK_MS);
    timers.current.limit = window.setTimeout(stop, VOICE_RECORD_MS);
  }

  function stop() {
    window.clearTimeout(timers.current.limit);
    window.clearInterval(timers.current.tick);
    const active = recorder.current;
    if (active && active.state !== "inactive") active.stop();
  }

  const busy = state !== "idle";
  return (
    <div className="flex flex-col gap-3" role="group" aria-labelledby={labelledBy}>
      <p className="text-sm text-ink-muted">{t("family.reminders.recorder.hint")}</p>
      {state === "recording" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="flex items-center gap-2 font-semibold">
            <span aria-hidden="true" className="size-3 rounded-full bg-danger motion-safe:animate-pulse" />
            {t("family.reminders.recorder.recording", { elapsed: clock(elapsed) })}
          </p>
          <Button variant="secondary" size="compact" onClick={stop}>
            {t("family.reminders.recorder.stop")}
          </Button>
        </div>
      ) : (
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
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="compact" disabled={disabled || busy} onClick={() => void start()}>
              {t(recording || currentUrl ? "family.reminders.recorder.rerecord" : "family.reminders.recorder.record")}
            </Button>
            {recording && (
              <Button variant="quiet" disabled={disabled || busy} onClick={() => onChange(null)}>
                {t("family.reminders.recorder.discard")}
              </Button>
            )}
          </div>
        </>
      )}
      {error && <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t(`family.reminders.recorder.${error}`)}</p>}
    </div>
  );
}
