/** Форма напоминания в кабинете (ТЗ 8.7.1): состояние, умолчания, проверка и тело запроса — чистые функции. */
import type { Schemas } from "@/api/client";
import type { ReminderKind } from "@/lib/reminderKinds";

export type Reminder = Schemas["ReminderOut"];
type CreateBody = Schemas["ReminderCreate"];

// Те же границы, что в `backend/app/schemas/reminders.py`: сервер всё равно проверит, а здесь — понятная ошибка сразу.
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const MAX_TIMES = 12;
export const MAX_DRUGS = 20;
export const TITLE_MAX = 80;
export const DOSE_NOTE_MAX = 140;
export const DRUG_NAME_MAX = 80;
export const DRUG_DOSE_MAX = 40;
export const ESCALATE_DEFAULT = 30;
export const ESCALATE_MIN = 10;
export const ESCALATE_MAX = 180;

export interface DrugRow {
  key: string;
  name: string;
  dose: string;
}

export interface ReminderFormState {
  kind: ReminderKind;
  title: string;
  doseNote: string;
  drugs: DrugRow[];
  times: string[];
  /** Время, набранное в поле, но ещё не добавленное чипом. */
  timeDraft: string;
  days: number[];
  requiresConfirmation: boolean;
  /** Пользователь сам менял флажок — смена типа его больше не трогает. */
  confirmationTouched: boolean;
  escalateAfter: string;
  active: boolean;
}

export type TimeError = "invalid" | "duplicate" | "tooMany" | "required";
export interface FormErrors {
  title?: "required" | "tooLong" | "invalid";
  doseNote?: "tooLong" | "invalid";
  times?: TimeError;
  days?: "required" | "invalid";
  escalateAfter?: "range";
  drugs?: "nameRequired" | "tooLong" | "tooMany" | "invalid";
}

let drugSeq = 0;
export function drugRow(name = "", dose = ""): DrugRow {
  drugSeq += 1;
  return { key: `drug-${drugSeq}`, name, dose };
}

/** Подтверждение по умолчанию — только для лекарств (ТЗ 8.7.1). */
export function confirmationDefault(kind: ReminderKind): boolean {
  return kind === "medication";
}

export function emptyForm(kind: ReminderKind = "medication"): ReminderFormState {
  return {
    kind,
    title: "",
    doseNote: "",
    drugs: [],
    times: [],
    timeDraft: "",
    days: [...ALL_DAYS],
    requiresConfirmation: confirmationDefault(kind),
    confirmationTouched: false,
    escalateAfter: String(ESCALATE_DEFAULT),
    active: true,
  };
}

export function fromReminder(r: Reminder): ReminderFormState {
  return {
    kind: r.kind,
    title: r.title,
    doseNote: r.dose_note ?? "",
    drugs: r.drugs.map((d) => drugRow(d.name, d.dose ?? "")),
    times: [...r.times],
    timeDraft: "",
    days: [...r.days_of_week],
    requiresConfirmation: r.requires_confirmation,
    confirmationTouched: true,
    escalateAfter: String(r.escalate_after_min),
    active: r.active,
  };
}

export function withKind(state: ReminderFormState, kind: ReminderKind): ReminderFormState {
  return {
    ...state,
    kind,
    requiresConfirmation: state.confirmationTouched ? state.requiresConfirmation : confirmationDefault(kind),
  };
}

/** «8:00», «08:00», «8.00», «0800» → «08:00» (24 часа); иначе null. */
export function parseTime(raw: string): string | null {
  const match = /^(\d{1,2})[:.]?(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function addTime(times: readonly string[], raw: string): { times: string[]; error?: TimeError } {
  const value = parseTime(raw);
  if (!value) return { times: [...times], error: "invalid" };
  if (times.includes(value)) return { times: [...times], error: "duplicate" };
  if (times.length >= MAX_TIMES) return { times: [...times], error: "tooMany" };
  return { times: [...times, value].sort() };
}

/** Время из чипов плюс набранное, но не добавленное (если оно корректно). */
export function effectiveTimes(state: ReminderFormState): { times: string[]; error?: TimeError } {
  if (state.times.length > MAX_TIMES) return { times: [], error: "tooMany" };
  if (state.times.some((time) => parseTime(time) !== time)) return { times: [], error: "invalid" };
  if (!state.timeDraft.trim()) return state.times.length ? { times: [...state.times] } : { times: [], error: "required" };
  const added = addTime(state.times, state.timeDraft);
  // Повтор уже добавленного времени не ошибка при сохранении: человек просто не стёр поле.
  if (added.error === "duplicate") return { times: [...state.times] };
  return added;
}

function escalateValue(state: ReminderFormState): number | null {
  if (!/^\d+$/.test(state.escalateAfter.trim())) return null;
  const value = Number(state.escalateAfter);
  return value >= ESCALATE_MIN && value <= ESCALATE_MAX ? value : null;
}

function filledDrugs(state: ReminderFormState): DrugRow[] {
  return state.drugs.filter((d) => d.name.trim() || d.dose.trim());
}

export function textError(value: string, max: number): "invalid" | "tooLong" | undefined {
  if (value.includes("\0")) return "invalid"; // DatabaseText
  if ([...value.trim()].length > max) return "tooLong";
}

export function validate(state: ReminderFormState): FormErrors {
  const errors: FormErrors = {};
  const title = state.title.trim() ? textError(state.title, TITLE_MAX) : "required";
  if (title) errors.title = title;
  const note = textError(state.doseNote, DOSE_NOTE_MAX);
  if (note) errors.doseNote = note;
  const times = effectiveTimes(state);
  if (times.error) errors.times = times.error;
  if (state.days.length === 0) errors.days = "required";
  else if (state.days.length > ALL_DAYS.length || state.days.some((day) => !ALL_DAYS.some((valid) => valid === day))) errors.days = "invalid";
  if (state.requiresConfirmation && escalateValue(state) == null) errors.escalateAfter = "range";
  if (state.kind === "medication") {
    const drugs = filledDrugs(state);
    if (drugs.length > MAX_DRUGS) errors.drugs = "tooMany";
    else if (drugs.some((d) => !d.name.trim())) errors.drugs = "nameRequired";
    else {
      const invalidDrug = drugs.map((d) => textError(d.name, DRUG_NAME_MAX) ?? textError(d.dose, DRUG_DOSE_MAX)).find(Boolean);
      if (invalidDrug) errors.drugs = invalidDrug;
    }
  }
  return errors;
}

export function hasErrors(errors: FormErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** Создание напоминания. */
export function toBody(state: ReminderFormState): CreateBody & { requires_confirmation: boolean } {
  const doseNote = state.doseNote.trim();
  return {
    kind: state.kind,
    title: state.title.trim(),
    dose_note: doseNote || null,
    // Препараты — только у лекарств (сервер иначе ответит 422); у других типов список очищается.
    drugs: state.kind === "medication"
      ? filledDrugs(state).map((d) => ({ name: d.name.trim(), dose: d.dose.trim() || null }))
      : [],
    times: effectiveTimes(state).times,
    days_of_week: [...state.days].sort((a, b) => a - b),
    requires_confirmation: state.requiresConfirmation,
    escalate_after_min: escalateValue(state) ?? ESCALATE_DEFAULT,
    active: state.active,
  };
}

/** PATCH содержит только изменения в форме. Пауза и правки расписания из другого окна сохраняются. */
export function toPatch(body: ReturnType<typeof toBody>, original: ReturnType<typeof toBody>): Schemas["ReminderPatch"] {
  const kindChanged = body.kind !== original.kind;
  return {
    ...(kindChanged ? { kind: body.kind } : {}),
    ...(body.title !== original.title ? { title: body.title } : {}),
    ...(body.dose_note !== original.dose_note ? { dose_note: body.dose_note } : {}),
    ...(kindChanged || JSON.stringify(body.drugs) !== JSON.stringify(original.drugs)
      ? { drugs: body.drugs } : {}),
    ...(JSON.stringify(body.times) !== JSON.stringify(original.times) ? { times: body.times } : {}),
    ...(JSON.stringify(body.days_of_week) !== JSON.stringify(original.days_of_week) ? { days_of_week: body.days_of_week } : {}),
    ...(body.requires_confirmation !== original.requires_confirmation ? { requires_confirmation: body.requires_confirmation } : {}),
    ...(body.escalate_after_min !== original.escalate_after_min ? { escalate_after_min: body.escalate_after_min } : {}),
  };
}
