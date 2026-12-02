/** История отметок за 14 дней: дни считаются в часовом поясе близкого, а не браузера семьи. */
import type { ReminderEvent } from "./api";

const DAY_MS = 24 * 60 * 60_000;

/** «2026-12-02» — местная дата момента в поясе `timeZone`. */
export function dayKey(moment: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(moment);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function keyDate(key: string): Date {
  return new Date(`${key}T00:00:00Z`);
}

/** `count` дней по `today` включительно, по возрастанию. */
export function lastDays(today: string, count: number): string[] {
  const end = keyDate(today).getTime();
  return Array.from({ length: count }, (_, i) => new Date(end - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

/** День недели по ISO: 1 — понедельник, 7 — воскресенье. */
export function isoWeekday(key: string): number {
  return ((keyDate(key).getUTCDay() + 6) % 7) + 1;
}

/** Недели с понедельника; клетки вне диапазона — null (календарная сетка). */
export function calendarWeeks(days: readonly string[]): (string | null)[][] {
  const first = days[0];
  if (first === undefined) return [];
  const cells: (string | null)[] = [...Array<null>(isoWeekday(first) - 1).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export function groupByDay(events: readonly ReminderEvent[], timeZone: string): Map<string, ReminderEvent[]> {
  const byDay = new Map<string, ReminderEvent[]>();
  for (const event of events) {
    const key = dayKey(new Date(event.scheduled_for), timeZone);
    byDay.set(key, [...(byDay.get(key) ?? []), event]);
  }
  for (const list of byDay.values()) list.sort((a, b) => Date.parse(a.scheduled_for) - Date.parse(b.scheduled_for));
  return byDay;
}

export const STATUS_ORDER = ["confirmed", "missed", "skipped", "notified", "pending"] as const satisfies readonly ReminderEvent["status"][];

export function countByStatus(events: readonly ReminderEvent[]): [ReminderEvent["status"], number][] {
  return STATUS_ORDER.map((status) => [status, events.filter((e) => e.status === status).length] as [ReminderEvent["status"], number])
    .filter(([, count]) => count > 0);
}
