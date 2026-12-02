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
  title?: "required" | "tooLong";
  doseNote?: "tooLong";
  times?: TimeError;
  days?: "required";
  escalateAfter?: "range";
  drugs?: "nameRequired" | "tooLong" | "tooMany";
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

export function validate(state: ReminderFormState): FormErrors {
  const errors: FormErrors = {};
  const title = state.title.trim();
  if (!title) errors.title = "required";
  else if (title.length > TITLE_MAX) errors.title = "tooLong";
  if (state.doseNote.trim().length > DOSE_NOTE_MAX) errors.doseNote = "tooLong";
  const times = effectiveTimes(state);
  if (times.error) errors.times = times.error;
  if (state.days.length === 0) errors.days = "required";
  if (state.requiresConfirmation && escalateValue(state) == null) errors.escalateAfter = "range";
  if (state.kind === "medication") {
    const drugs = filledDrugs(state);
    if (drugs.length > MAX_DRUGS) errors.drugs = "tooMany";
    else if (drugs.some((d) => !d.name.trim())) errors.drugs = "nameRequired";
    else if (drugs.some((d) => d.name.trim().length > DRUG_NAME_MAX || d.dose.trim().length > DRUG_DOSE_MAX)) errors.drugs = "tooLong";
  }
  return errors;
}

export function hasErrors(errors: FormErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** Тело для POST и PATCH: все поля целиком; сервер сам поймёт, менялось ли расписание. */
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
