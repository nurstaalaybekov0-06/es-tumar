/** Время и часть суток пожилого — в часовом поясе подопечного (ТЗ 5.2, 8.20). */
export type PartOfDay = "morning" | "day" | "evening" | "night";

/** Границы 8.20 (те же, что в вопросе ориентации): утро 05:00–11:59, день 12:00–16:59, вечер 17:00–21:59, ночь 22:00–04:59. */
export function partOfDay(hour: number): PartOfDay {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "day";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

export function localClock(now: Date, timeZone: string): { hour: number; minute: number; text: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", numberingSystem: "latn",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return { hour, minute, text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

export function localDate(now: Date, timeZone: string, lang: string): string {
  const locales = lang === "ky" ? ["ky-KG", "ru-RU", "en-GB"] : ["ru-RU", "en-GB"];
  return new Intl.DateTimeFormat(locales, { timeZone, weekday: "long", day: "numeric", month: "long" }).format(now);
}

export function safeTimeZone(timeZone: string | undefined): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone ?? "Asia/Bishkek";
  } catch {
    return "Asia/Bishkek";
  }
}

/** Местная дата подопечного `YYYY-MM-DD` — ключ раскладки дня в «Соедини по порядку» (ТЗ 8.4.3). */
export function localIsoDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", numberingSystem: "latn",
  }).formatToParts(now);
  const part = (type: string) => parts.find((value) => value.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
