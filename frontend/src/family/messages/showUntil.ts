/** Срок показа сообщения дня (ТЗ 8.18.1): «до конца дня» или «до даты» — по местному времени близкого. */

const DAY_MS = 24 * 60 * 60_000;
/** Как `MAX_SHOW_DAYS` на сервере: «до даты» — не дальше месяца. */
export const MAX_SHOW_DAYS = 30;
export const DAY_NOTE_MAX = 140;

function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(at.getTime() / 1000) * 1000;
}

/** Момент местной полуночи, с которой начинается день `dateKey` («2026-12-05») в поясе `timeZone`. */
export function zonedMidnight(dateKey: string, timeZone: string): Date {
  const [y = 0, m = 1, d = 1] = dateKey.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  let at = wall;
  for (let i = 0; i < 2; i += 1) at = wall - offsetMs(new Date(at), timeZone);
  return new Date(at);
}

export function addDays(dateKey: string, days: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Показывать до конца дня `dateKey` включительно. */
export function untilEndOf(dateKey: string, timeZone: string): Date {
  return zonedMidnight(addDays(dateKey, 1), timeZone);
}
