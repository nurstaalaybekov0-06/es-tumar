import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { ApiFailure, voiceFilename } from "@/family/reminders/api";
import { dayKey } from "@/family/reminders/history";
import { VoiceNoteRecorder } from "@/family/reminders/VoiceNoteRecorder";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { messagesKey, sendDayNote } from "./api";
import { addDays, DAY_NOTE_MAX, MAX_SHOW_DAYS, untilEndOf } from "./showUntil";

type Until = "today" | "date";
type FieldError = "textRequired" | "textTooLong" | "dateRequired" | "dateRange";

function reasonKey(error: unknown): string {
  if (!(error instanceof ApiFailure)) return "send";
  if (error.code === "VOICE_TOO_LONG") return "voiceTooLong";
  if (error.code === "MEDIA_UNAVAILABLE") return "media";
  if (error.code === "STORAGE_UNAVAILABLE") return "storage";
  if (error.code === "INVALID_AUDIO" || error.code === "FILE_TOO_LARGE" || error.status === 413) return "voiceInvalid";
  return "send";
}

/** «Написать сообщение на экран» (ТЗ 8.18.1): текст ≤ 140, срок показа, голос по желанию (на странице сообщений). */
export function DayNoteForm({ rid, timeZone, withVoice = false, onSent }: {
  rid: string;
  timeZone: string;
  withVoice?: boolean;
  onSent?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const id = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const today = dayKey(new Date(), timeZone);
  const lastDay = addDays(today, MAX_SHOW_DAYS - 1);
  const [text, setText] = useState("");
  const [until, setUntil] = useState<Until>("today");
  const [date, setDate] = useState(() => addDays(today, 1));
  const [voice, setVoice] = useState<Blob | null>(null);
  // Пока идёт запись, отправка ждёт: иначе голос не попадёт в сообщение.
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [sent, setSent] = useState(false);
  const trimmed = text.trim();
  const textError: FieldError | null = !trimmed ? "textRequired" : trimmed.length > DAY_NOTE_MAX ? "textTooLong" : null;
  const dateError: FieldError | null = until !== "date" ? null : !date ? "dateRequired" : date < today || date > lastDay ? "dateRange" : null;

  const send = useMutation({
    mutationFn: () =>
      sendDayNote(rid, {
        text: trimmed,
        // «До конца дня» сервер ставит сам по поясу близкого.
        showUntil: until === "date" ? untilEndOf(date, timeZone) : null,
        voice,
        voiceName: voice ? voiceFilename(voice) : "",
      }),
    onSuccess: async () => {
      setText("");
      setVoice(null);
      setShowErrors(false);
      setSent(true);
      onSent?.();
      await queryClient.invalidateQueries({ queryKey: messagesKey(rid) });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (send.isPending || voiceBusy) return;
    setShowErrors(true);
    setSent(false);
    if (textError) {
      textRef.current?.focus();
      return;
    }
    if (dateError) {
      dateRef.current?.focus();
      return;
    }
    send.mutate();
  }

  const shownText = showErrors ? textError : null;
  const shownDate = showErrors ? dateError : null;
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <fieldset disabled={send.isPending} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-text`} className="font-semibold">{t("family.messages.text")}</label>
          <textarea
            id={`${id}-text`}
            ref={textRef}
            value={text}
            rows={2}
            maxLength={DAY_NOTE_MAX}
            placeholder={t("family.messages.placeholder")}
            aria-invalid={shownText ? true : undefined}
            aria-describedby={`${id}-count${shownText ? ` ${id}-text-error` : ""}`}
            onChange={(e) => {
              setText(e.target.value);
              setSent(false);
            }}
            className={cn(
              "min-h-control w-full rounded-md border-2 border-control-line bg-paper px-3 py-2 text-base text-ink placeholder:text-ink-muted hover:border-ink",
              shownText && "border-ink",
            )}
          />
          <p id={`${id}-count`} className="text-sm text-ink-muted tabular-nums">{t("family.messages.count", { count: trimmed.length, max: DAY_NOTE_MAX })}</p>
          {shownText && <p id={`${id}-text-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t(`family.messages.errors.${shownText}`)}</p>}
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="font-semibold">{t("family.messages.until")}</legend>
          <div className="flex flex-wrap gap-x-6">
            {(["today", "date"] as const).map((value) => (
              <label key={value} className="flex min-h-control cursor-pointer items-center gap-2">
                <input type="radio" name={`${id}-until`} value={value} checked={until === value} onChange={() => setUntil(value)} className="size-5 accent-primary" />
                {t(value === "today" ? "family.messages.untilToday" : "family.messages.untilDate")}
              </label>
            ))}
          </div>
          {until === "date" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-date`} className="text-sm font-semibold">{t("family.messages.lastDay")}</label>
              <input
                id={`${id}-date`}
                ref={dateRef}
                type="date"
                value={date}
                min={today}
                max={lastDay}
                aria-invalid={shownDate ? true : undefined}
                aria-describedby={shownDate ? `${id}-date-error` : undefined}
                onChange={(e) => setDate(e.target.value)}
                className="min-h-control w-fit rounded-md border-2 border-control-line bg-paper px-3 text-base hover:border-ink"
              />
              {shownDate && <p id={`${id}-date-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t(`family.messages.errors.${shownDate}`)}</p>}
            </div>
          )}
        </fieldset>

        {withVoice && (
          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend id={`${id}-voice`} className="font-semibold">{t("family.messages.voice")}</legend>
            <VoiceNoteRecorder
              recording={voice}
              currentUrl={null}
              onChange={setVoice}
              onBusyChange={setVoiceBusy}
              disabled={send.isPending}
              labelledBy={`${id}-voice`}
              hint={t("family.messages.voiceHint")}
            />
          </fieldset>
        )}
      </fieldset>

      {send.isError && <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 font-semibold">{t(`family.messages.errors.${reasonKey(send.error)}`)}</p>}
      <p role="status" className={sent ? "font-semibold text-primary" : "sr-only"}>{sent ? t("family.messages.sent") : ""}</p>
      <Button type="submit" className="self-start" disabled={send.isPending || voiceBusy}>
        {t(send.isPending ? "family.messages.sending" : "family.messages.send")}
      </Button>
    </form>
  );
}
