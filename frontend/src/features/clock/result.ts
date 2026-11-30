import type { ClockScore } from "./api";

export type LevelTone = "ok" | "attention" | "concern" | "neutral";

/**
 * Что показывать про уровень (ТЗ 8.1.8): при образовании < 5 лет сервер присылает level = null и текст про
 * образование вместо уровня; при неизвестном образовании — уровень с припиской «зависит от образования».
 */
export function levelView(result: Pick<ClockScore, "level" | "level_text" | "education_note">): {
  tone: LevelTone;
  text: string;
  note: string | null;
} {
  return {
    tone: result.level ?? "neutral",
    text: result.level_text,
    note: result.education_note ?? null,
  };
}

/** Варианты вопроса гостя об образовании → годы учёбы для API (`null` — не хочет отвечать). */
export const GUEST_EDUCATION = [
  { key: "none", years: 0 },
  { key: "y1_4", years: 3 },
  { key: "y5_9", years: 7 },
  { key: "y10plus", years: 10 },
  { key: "skip", years: null },
] as const;

export type GuestEducationKey = (typeof GUEST_EDUCATION)[number]["key"];
