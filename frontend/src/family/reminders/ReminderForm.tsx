import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { KIND_ICONS, REMINDER_KINDS } from "@/lib/reminderKinds";
import { useBlobSrc } from "@/lib/useBlobSrc";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { ChoiceCards } from "@/ui/ChoiceCards";
import { cn } from "@/ui/cn";
import { Field } from "@/ui/Field";
import { ErrorState } from "@/ui/states";

import { ApiFailure, createReminder, patchReminder, refreshAfterReminderChange, uploadMedia, voiceFilename, type Reminder } from "./api";
import {
  addTime, ALL_DAYS, DRUG_DOSE_MAX, DRUG_NAME_MAX, drugRow, emptyForm, fromReminder, hasErrors, MAX_DRUGS, textError, toBody, toPatch, validate, withKind,
  type FormErrors, type ReminderFormState, type TimeError,
} from "./form";
import { VoiceNoteRecorder } from "./VoiceNoteRecorder";

const PHOTO_MAX_BYTES = 5 * 1024 * 1024; // как `media.PHOTO_MAX_BYTES` на сервере
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const FIELD_ORDER = ["title", "doseNote", "drugs", "times", "days", "photo", "escalateAfter"] as const;

type Stage = "save" | "photo" | "voice";

class StageError extends Error {
  constructor(readonly stage: Stage, readonly failure: unknown) {
    super(stage);
  }
}

function reasonKey(error: unknown): string {
  if (!(error instanceof ApiFailure)) return "other";
  if (error.code === "INVALID_IMAGE") return "invalidImage";
  if (error.code === "FILE_TOO_LARGE" || error.status === 413) return "tooLarge";
  if (error.code === "VOICE_TOO_LONG") return "tooLong";
  if (error.code === "INVALID_AUDIO") return "invalidAudio";
  if (error.code === "MEDIA_UNAVAILABLE") return "media";
  if (error.code === "STORAGE_UNAVAILABLE") return "storage";
  return "other";
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Форма напоминания (ТЗ 8.7.1): создание и изменение; фото и голос загружаются после сохранения полей. */
export function ReminderForm({ rid, reminder, timeZone, onDone, onCancel }: {
  rid: string;
  reminder: Reminder | null;
  timeZone: string;
  onDone: (saved: Reminder) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<ReminderFormState>(() => (reminder ? fromReminder(reminder) : emptyForm()));
  const [showErrors, setShowErrors] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [timeError, setTimeError] = useState<TimeError | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoError, setPhotoError] = useState<"photoTooLarge" | "photoType" | null>(null);
  const [voice, setVoice] = useState<Blob | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [saved, setSaved] = useState<Reminder | null>(reminder);
  const lastSubmitted = useRef(reminder ? toBody(state) : null);
  const submitting = useRef(false);
  const photoPreview = useBlobSrc(photo);
  const errors = validate(state);
  const shown: FormErrors = showErrors ? errors : {};
  const timesError = timeError ?? shown.times;
  const medication = state.kind === "medication";

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (focusRequest === 0) return;
    const first = FIELD_ORDER.find((field) => field === "photo" ? photoError : errors[field]);
    if (!first) return;
    const target = document.getElementById(`${id}-${first}`);
    (first === "drugs" ? target?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? target : target)?.focus();
    // Фокус — только по нажатию «Сохранить», не при каждом изменении ошибок.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const save = useMutation({
    mutationFn: async () => {
      const body = toBody(state);
      let current: Reminder;
      try {
        current = saved && lastSubmitted.current
          ? await patchReminder(saved.id, toPatch(body, lastSubmitted.current))
          : await createReminder(rid, body);
      } catch (error) {
        throw new StageError("save", error);
      }
      lastSubmitted.current = body;
      setSaved(current);
      setState((s) => ({ ...s, times: body.times, timeDraft: "" }));
      try {
        if (photo) {
          try {
            current = await uploadMedia(current.id, "photo", photo, photo.name || "photo.jpg");
          } catch (error) {
            throw new StageError("photo", error);
          }
          setPhoto(null);
          setSaved(current);
        }
        if (voice) {
          try {
            current = await uploadMedia(current.id, "voice", voice, voiceFilename(voice));
          } catch (error) {
            throw new StageError("voice", error);
          }
          setVoice(null);
          setSaved(current);
        }
      } finally {
        await refreshAfterReminderChange(queryClient, rid, current);
      }
      return current;
    },
    onSettled: () => { submitting.current = false; },
    onSuccess: (current) => onDone(current),
  });
  const busy = save.isPending;

  function update(patch: Partial<ReminderFormState>) {
    setState((s) => ({ ...s, ...patch }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || busy || voiceBusy) return;
    setShowErrors(true);
    setTimeError(null);
    if (hasErrors(errors) || photoError) {
      setFocusRequest((n) => n + 1);
      return;
    }
    submitting.current = true;
    save.mutate();
  }

  function addDraftTime() {
    const result = addTime(state.times, state.timeDraft);
    if (result.error) {
      setTimeError(result.error);
      return;
    }
    setTimeError(null);
    update({ times: result.times, timeDraft: "" });
  }

  function onTimeKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addDraftTime();
  }

  function removeTime(time: string) {
    update({ times: state.times.filter((x) => x !== time) });
    document.getElementById(`${id}-times`)?.focus();
  }

  function toggleDay(day: number) {
    update({ days: state.days.includes(day) ? state.days.filter((d) => d !== day) : [...state.days, day].sort((a, b) => a - b) });
  }

  function pickPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type)) {
      setPhotoError("photoType");
      return;
    }
    if (file.size > PHOTO_MAX_BYTES) {
      setPhotoError("photoTooLarge");
      return;
    }
    setPhotoError(null);
    setPhoto(file);
  }

  const failure = save.error instanceof StageError ? save.error : null;
  const failureText = !failure
    ? null
    : failure.stage === "save"
      ? t(failure.failure instanceof ApiFailure && failure.failure.status === 404 ? "family.reminders.form.errors.notFound" : "family.reminders.form.errors.save")
      : `${t(`family.reminders.form.errors.${failure.stage}Failed`, { reason: t(`family.reminders.form.errors.reason.${reasonKey(failure.failure)}`) })} ${t("family.reminders.form.errors.retryHint")}`;
  const errorText = (key: string | undefined, prefix: string) => (key ? t(`family.reminders.form.errors.${prefix}${capitalize(key)}`) : null);

  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 id={`${id}-heading`} ref={heading} tabIndex={-1} className="font-display text-xl font-semibold">
        {t(reminder ? "family.reminders.form.editTitle" : "family.reminders.form.newTitle")}
      </h2>
      <form noValidate onSubmit={submit} className="flex flex-col gap-6">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-6">
          <ChoiceCards
            legend={t("family.reminders.form.kind")}
            name={`${id}-kind`}
            value={state.kind}
            columns={3}
            choices={REMINDER_KINDS.map((kind) => ({
              value: kind,
              title: <><span aria-hidden="true">{KIND_ICONS[kind]}</span> {t(`family.reminders.kinds.${kind}`)}</>,
            }))}
            onChange={(kind) => setState((s) => withKind(s, kind))}
          />

          <Field
            id={`${id}-title`}
            label={t("family.reminders.form.title")}
            value={state.title}
            placeholder={t(`family.reminders.form.titlePlaceholder.${state.kind}`)}
            onChange={(e) => update({ title: e.target.value })}
            error={errorText(shown.title, "title")}
            autoComplete="off"
          />
          <Field
            id={`${id}-doseNote`}
            label={t(medication ? "family.reminders.form.doseNote" : "family.reminders.form.note")}
            hint={t("family.reminders.form.noteHint")}
            value={state.doseNote}
            placeholder={medication ? t("family.reminders.form.doseNotePlaceholder") : undefined}
            onChange={(e) => update({ doseNote: e.target.value })}
            error={errorText(shown.doseNote, "doseNote")}
            autoComplete="off"
          />

          {medication && (
            <fieldset id={`${id}-drugs`} tabIndex={-1} className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-drugs-hint${shown.drugs ? ` ${id}-drugs-error` : ""}`}>
              <legend className="font-semibold">{t("family.reminders.form.drugs")}</legend>
              <p id={`${id}-drugs-hint`} className="-mt-2 text-sm text-ink-muted">{t("family.reminders.form.drugsHint")}</p>
              {state.drugs.map((drug, index) => (
                <div key={drug.key} className="grid items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
                  <Field
                    label={t("family.reminders.form.drugName", { n: index + 1 })}
                    value={drug.name}
                    placeholder={t("family.reminders.form.drugNamePlaceholder")}
                    aria-invalid={Boolean(shown.drugs && (textError(drug.name, DRUG_NAME_MAX) || (!drug.name.trim() && drug.dose.trim())))}
                    aria-describedby={shown.drugs ? `${id}-drugs-error` : undefined}
                    onChange={(e) => update({ drugs: state.drugs.map((d) => (d.key === drug.key ? { ...d, name: e.target.value } : d)) })}
                    autoComplete="off"
                  />
                  <Field
                    label={t("family.reminders.form.drugDose")}
                    value={drug.dose}
                    placeholder={t("family.reminders.form.drugDosePlaceholder")}
                    aria-invalid={Boolean(shown.drugs && textError(drug.dose, DRUG_DOSE_MAX))}
                    aria-describedby={shown.drugs ? `${id}-drugs-error` : undefined}
                    onChange={(e) => update({ drugs: state.drugs.map((d) => (d.key === drug.key ? { ...d, dose: e.target.value } : d)) })}
                    autoComplete="off"
                  />
                  <Button
                    variant="quiet"
                    aria-label={t("family.reminders.form.drugRemove", { n: index + 1 })}
                    onClick={() => update({ drugs: state.drugs.filter((d) => d.key !== drug.key) })}
                  >
                    {t("family.reminders.delete")}
                  </Button>
                </div>
              ))}
              {shown.drugs && <p id={`${id}-drugs-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{errorText(shown.drugs, "drugs")}</p>}
              {state.drugs.length < MAX_DRUGS && (
                <Button variant="neutral" size="compact" className="self-start" onClick={() => update({ drugs: [...state.drugs, drugRow()] })}>
                  + {t("family.reminders.form.drugAdd")}
                </Button>
              )}
            </fieldset>
          )}

          <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-times-hint${timesError ? ` ${id}-times-error` : ""}`}>
            <legend className="font-semibold">{t("family.reminders.form.times")}</legend>
            <p id={`${id}-times-hint`} className="-mt-2 text-sm text-ink-muted">{t("family.reminders.form.timesHint", { zone: timeZone })}</p>
            {state.times.length > 0 ? (
              <ul className="flex flex-wrap gap-2" aria-label={t("family.reminders.form.times")}>
                {state.times.map((time) => (
                  <li key={time} className="flex items-center rounded-full border-2 border-primary bg-primary-soft ps-4 font-semibold tabular-nums text-primary">
                    {time}
                    <button
                      type="button"
                      aria-label={t("family.reminders.form.timeRemove", { time })}
                      onClick={() => removeTime(time)}
                      className="grid size-control-small place-items-center rounded-full text-xl hover:bg-primary hover:text-on-primary"
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-muted">{t("family.reminders.form.timesEmpty")}</p>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <label htmlFor={`${id}-times`} className="sr-only">{t("family.reminders.form.timeInput")}</label>
              <input
                id={`${id}-times`}
                value={state.timeDraft}
                inputMode="numeric"
                placeholder="08:00"
                maxLength={5}
                autoComplete="off"
                aria-invalid={timesError ? true : undefined}
                aria-describedby={`${id}-times-hint${timesError ? ` ${id}-times-error` : ""}`}
                onChange={(e) => {
                  setTimeError(null);
                  update({ timeDraft: e.target.value });
                }}
                onKeyDown={onTimeKey}
                className={cn(
                  "min-h-control w-28 rounded-md border-2 border-control-line bg-paper px-3 text-base tabular-nums text-ink placeholder:text-ink-muted hover:border-ink",
                  timesError && "border-ink",
                )}
              />
              <Button variant="neutral" size="compact" onClick={addDraftTime}>
                {t("family.reminders.form.timeAdd")}
              </Button>
            </div>
            {timesError && <p id={`${id}-times-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{errorText(timesError, "times")}</p>}
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-3" aria-describedby={`${id}-days-hint${shown.days ? ` ${id}-days-error` : ""}`}>
            <legend className="font-semibold">{t("family.reminders.form.days")}</legend>
            <p id={`${id}-days-hint`} className="-mt-2 text-sm text-ink-muted">{t("family.reminders.form.daysHint")}</p>
            <div className="flex flex-wrap gap-2">
              {ALL_DAYS.map((day, index) => (
                <Button
                  key={day}
                  id={index === 0 ? `${id}-days` : undefined}
                  variant="neutral"
                  size="compact"
                  aria-pressed={state.days.includes(day)}
                  title={t(`family.reminders.daysLong.${day}`)}
                  className="min-w-control"
                  onClick={() => toggleDay(day)}
                >
                  {t(`family.reminders.daysShort.${day}`)}
                </Button>
              ))}
              {state.days.length < ALL_DAYS.length && (
                <Button variant="quiet" onClick={() => update({ days: [...ALL_DAYS] })}>
                  {t("family.reminders.form.everyDay")}
                </Button>
              )}
            </div>
            {shown.days && <p id={`${id}-days-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{errorText(shown.days, "days")}</p>}
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="font-semibold">{t("family.reminders.form.photo")}</legend>
            <p className="-mt-2 text-sm text-ink-muted">{t("family.reminders.form.photoHint")}</p>
            {photo ? (
              <figure className="flex flex-col gap-2">
                <img ref={photoPreview} alt="" className="max-h-48 w-fit max-w-full rounded-md border border-line object-contain" />
                <figcaption className="text-sm font-semibold">{t("family.reminders.form.photoNew")}</figcaption>
                <Button variant="quiet" className="self-start" onClick={() => { setPhoto(null); setPhotoError(null); }}>{t("family.reminders.form.photoDiscard")}</Button>
              </figure>
            ) : saved?.photo_url && (
              <figure className="flex flex-col gap-2">
                <img src={saved.photo_url} alt="" className="max-h-48 w-fit max-w-full rounded-md border border-line object-contain" />
                <figcaption className="text-sm">{t("family.reminders.form.photoCurrent")}</figcaption>
              </figure>
            )}
            <input
              id={`${id}-photo`}
              type="file"
              accept={PHOTO_TYPES.join(",")}
              aria-label={t("family.reminders.form.photo")}
              aria-invalid={photoError ? true : undefined}
              aria-describedby={photoError ? `${id}-photo-error` : undefined}
              onChange={pickPhoto}
              className="min-h-control max-w-full text-base file:me-3 file:min-h-control file:cursor-pointer file:rounded-md file:border-2 file:border-control-line file:bg-paper file:px-3 file:font-semibold file:text-ink hover:file:border-ink"
            />
            {photoError && (
              <>
                <p id={`${id}-photo-error`} role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t(`family.reminders.form.errors.${photoError}`)}</p>
                {!photo && <Button variant="quiet" className="self-start" onClick={() => setPhotoError(null)}>{t("family.reminders.form.photoDiscard")}</Button>}
              </>
            )}
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend id={`${id}-voice`} className="font-semibold">{t("family.reminders.voice")}</legend>
            <VoiceNoteRecorder recording={voice} currentUrl={saved?.voice_url ?? null} onChange={setVoice} onBusyChange={setVoiceBusy} disabled={busy} labelledBy={`${id}-voice`} />
          </fieldset>

          <div className="flex flex-col gap-3">
            <Checkbox
              label={<><span className="font-semibold">{t("family.reminders.form.confirm")}</span><span className="block text-sm text-ink-muted">{t("family.reminders.form.confirmHint")}</span></>}
              checked={state.requiresConfirmation}
              onChange={(e) => update({ requiresConfirmation: e.target.checked, confirmationTouched: true })}
            />
            {state.requiresConfirmation && (
              <Field
                id={`${id}-escalateAfter`}
                label={t("family.reminders.form.escalate")}
                hint={t("family.reminders.form.escalateHint")}
                value={state.escalateAfter}
                inputMode="numeric"
                maxLength={3}
                className="max-w-xs"
                onChange={(e) => update({ escalateAfter: e.target.value })}
                error={errorText(shown.escalateAfter, "escalate")}
              />
            )}
          </div>
        </fieldset>

        {failureText && <ErrorState message={failureText} />}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" aria-disabled={busy || voiceBusy || undefined}>{t(busy ? "family.reminders.form.saving" : "family.reminders.form.save")}</Button>
          <Button variant="neutral" onClick={onCancel} disabled={busy}>{t("family.reminders.form.cancel")}</Button>
        </div>
      </form>
    </section>
  );
}
