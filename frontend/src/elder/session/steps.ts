/**
 * Последовательность шагов сессий (ТЗ 8.5, 8.16): ежедневное занятие и ежемесячная проверка.
 * Чистые функции — порядок шагов и отчёт для `POST /device/sessions/{id}/finish`.
 */
import type { Schemas } from "@/api/client";

import type { DailyGame } from "../games/GameRunner";

type SupportLevel = Schemas["DeviceMe"]["support_level"];
type StepStatus = "done" | "skipped" | "postponed";

export const DAILY_GAMES: readonly DailyGame[] = ["sequence", "pairs", "trail"];

/** Речь (8.3, 8.21) и настроение (GDS-15, 8.23) появятся в фазе 7 — до тех пор шаги пропускаются (ТЗ 8.5). */
export const PHASE7_READY = false;

export type PracticeStep = "assisted" | "intro" | "wellbeing" | DailyGame | "done";
export type CheckStep = "assisted" | "intro" | "wellbeing" | "memorize" | "orientation" | "clock" | "speech" | "recall" | "mood" | "done";

/** Шаги, которые попадают в отчёт сессии и в точки прогресса (вступление, вопрос о родственнике и финал — нет). */
const SERVICE_STEPS = new Set<string>(["assisted", "intro", "done"]);

/** `null` — в режиме «Под присмотром» сессии недоступны (ТЗ 8.16.2). */
export function practiceSteps(level: SupportLevel): PracticeStep[] | null {
  if (level === "supervised") return null;
  return [...(level === "supported" ? (["assisted"] as const) : []), "intro", "wellbeing", ...DAILY_GAMES, "done"];
}

/**
 * Шаги 8.5 1–9: самочувствие → запоминание → ориентация → часы → (речь) → вспоминание → (настроение раз в 3 месяца) → спасибо.
 * В режиме «С поддержкой» сначала — «Рядом есть родственник?».
 */
export function checkSteps(level: SupportLevel, { phase7 = PHASE7_READY, moodDue = false } = {}): CheckStep[] | null {
  if (level === "supervised") return null;
  return [
    ...(level === "supported" ? (["assisted"] as const) : []),
    "intro",
    "wellbeing",
    "memorize",
    "orientation",
    "clock",
    ...(phase7 ? (["speech"] as const) : []),
    "recall",
    ...(phase7 && moodDue ? (["mood"] as const) : []),
    "done",
  ];
}

/** Шаги, отмеченные точками прогресса. */
export function progressSteps<S extends string>(steps: readonly S[]): S[] {
  return steps.filter((step) => !SERVICE_STEPS.has(step));
}

/**
 * Отчёт сессии: пройденные шаги — `done`, остальные — `skipped` (в том числе шаги фазы 7, которых ещё нет).
 * `failed` — шаги, которые человек прошёл, но результат не сохранился (например, тест часов без модели цифр).
 */
export function stepsReport(
  steps: readonly string[],
  completed: ReadonlySet<string>,
  { extra = [], failed = new Set<string>() }: { extra?: readonly string[]; failed?: ReadonlySet<string> } = {},
): Record<string, StepStatus> {
  const report: Record<string, StepStatus> = {};
  for (const step of [...progressSteps(steps), ...extra]) {
    report[step] = completed.has(step) && !failed.has(step) ? "done" : "skipped";
  }
  return report;
}

/** Шаги проверки фазы 7, которых нет в последовательности, — в отчёт как `skipped` (ТЗ 8.5, п. 6 и 8). */
export function missingCheckSteps(steps: readonly CheckStep[]): CheckStep[] {
  return (["speech", "mood"] as const).filter((step) => !steps.includes(step));
}
