import type { Schemas } from "@/api/client";

export type ReminderKind = Schemas["ReminderOut"]["kind"];

/** Типы напоминаний в порядке формы (ТЗ 8.7.1) и их значки — общие для телефона и кабинета. */
export const REMINDER_KINDS: readonly ReminderKind[] = ["medication", "meal", "water", "gas", "custom"];

export const KIND_ICONS: Record<ReminderKind, string> = {
  medication: "💊",
  meal: "🍲",
  water: "💧",
  gas: "🔥",
  custom: "🔔",
};
