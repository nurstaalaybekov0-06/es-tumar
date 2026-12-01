/**
 * Ориентация во времени (ТЗ 8.20): чистые функции. Сезоны по календарю, в первые и последние 14 дней сезона
 * засчитывается и соседний; части суток по границам 8.20, в пределах часа от границы засчитывается и соседняя.
 */
import { partOfDay, type PartOfDay } from "../home/time";

export type Season = "winter" | "spring" | "summer" | "autumn";
export const SEASONS: readonly Season[] = ["winter", "spring", "summer", "autumn"];
export const PARTS: readonly PartOfDay[] = ["morning", "day", "evening", "night"];
export const SEASON_MARGIN_DAYS = 14;
export const PART_MARGIN_MIN = 60;

export interface LocalParts {
  year: number;
  month: number; // 1–12
  day: number;
  weekday: number; // 1 = понедельник … 7 = воскресенье
  hour: number;
  minute: number;
}

export function localParts(now: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  return { year: +get("year"), month: +get("month"), day: +get("day"), weekday, hour: +get("hour") % 24, minute: +get("minute") };
}

export function seasonOf(month: number): Season {
  if (month === 12 || month <= 2) return "winter";
  if (month <= 5) return "spring";
  if (month <= 8) return "summer";
  return "autumn";
}

const SEASON_START_MONTH: Record<Season, number> = { winter: 12, spring: 3, summer: 6, autumn: 9 };

function dayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function acceptedSeasons({ year, month, day }: Pick<LocalParts, "year" | "month" | "day">): Season[] {
  const season = seasonOf(month);
  const index = SEASONS.indexOf(season);
  const startMonth = SEASON_START_MONTH[season];
  const startYear = season === "winter" && month <= 2 ? year - 1 : year;
  const start = dayNumber(startYear, startMonth, 1);
  const nextSeason = SEASONS[(index + 1) % 4]!;
  const nextStartMonth = SEASON_START_MONTH[nextSeason];
  const nextStart = dayNumber(nextSeason === "winter" ? year : season === "winter" && month === 12 ? year + 1 : startYear + (startMonth === 12 ? 1 : 0), nextStartMonth, 1);
  const today = dayNumber(year, month, day);
  const out = new Set<Season>([season]);
  if (today - start < SEASON_MARGIN_DAYS) out.add(SEASONS[(index + 3) % 4]!);
  if (nextStart - today <= SEASON_MARGIN_DAYS) out.add(nextSeason);
  return SEASONS.filter((s) => out.has(s));
}

const BOUNDARIES: readonly { at: number; before: PartOfDay; after: PartOfDay }[] = [
  { at: 5 * 60, before: "night", after: "morning" },
  { at: 12 * 60, before: "morning", after: "day" },
  { at: 17 * 60, before: "day", after: "evening" },
  { at: 22 * 60, before: "evening", after: "night" },
];

export function acceptedParts(hour: number, minute: number): PartOfDay[] {
  const now = hour * 60 + minute;
  const out = new Set<PartOfDay>([partOfDay(hour)]);
  for (const b of BOUNDARIES) {
    const distance = Math.min(Math.abs(now - b.at), 1440 - Math.abs(now - b.at));
    if (distance <= PART_MARGIN_MIN) {
      out.add(b.before);
      out.add(b.after);
    }
  }
  return PARTS.filter((p) => out.has(p));
}

/** Пять вариантов года: текущий ±2 в случайном порядке. */
export function yearOptions(year: number, random: () => number = Math.random): number[] {
  const years = [year - 2, year - 1, year, year + 1, year + 2];
  for (let i = years.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [years[i], years[j]] = [years[j]!, years[i]!];
  }
  return years;
}

export type OrientationKey = "weekday" | "month" | "year" | "season" | "part_of_day";
export const ORIENTATION_ORDER: readonly OrientationKey[] = ["weekday", "month", "year", "season", "part_of_day"];

export interface OrientationAnswers {
  weekday: number;
  month: number;
  year: number;
  season: Season;
  part_of_day: PartOfDay;
}

/** Балл 0–5 и вопросы с ошибкой; правильность — на момент ответа (местное время подопечного). */
export function scoreOrientation(answers: OrientationAnswers, at: LocalParts): { score: number; wrong: OrientationKey[] } {
  const ok: Record<OrientationKey, boolean> = {
    weekday: answers.weekday === at.weekday,
    month: answers.month === at.month,
    year: answers.year === at.year,
    season: acceptedSeasons(at).includes(answers.season),
    part_of_day: acceptedParts(at.hour, at.minute).includes(answers.part_of_day),
  };
  const wrong = ORIENTATION_ORDER.filter((k) => !ok[k]);
  return { score: 5 - wrong.length, wrong };
}
