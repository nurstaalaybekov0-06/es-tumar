import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { TONE_CLASS, type Tone } from "@/family/recipient/levels";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";

import { ApiFailure, canConfirm, HISTORY_DAYS, useConfirmEvent, type ReminderEvent } from "./api";
import { calendarWeeks, countByStatus, dayKey, groupByDay, lastDays } from "./history";
import { useReminderNow } from "./useReminderNow";

type Status = ReminderEvent["status"];

const STATUS_GLYPH: Record<Status, string> = { confirmed: "✓", missed: "!", skipped: "–", notified: "●", pending: "○" };
const STATUS_TONE: Record<Status, Tone> = { confirmed: "ok", missed: "notable", skipped: "neutral", notified: "neutral", pending: "neutral" };
const LEGEND: readonly Status[] = ["confirmed", "missed", "skipped", "notified", "pending"];
const MAX_MARKS = 6;

function dayTone(events: readonly ReminderEvent[]): Tone | null {
  if (events.length === 0) return null;
  if (events.some((e) => e.status === "missed")) return "notable";
  if (events.some((e) => e.status === "pending" || e.status === "notified")) return null;
  if (events.some((e) => e.status === "confirmed")) return "ok";
  return "neutral";
}

function Mark({ status }: { status: Status }) {
  return (
    <span aria-hidden="true" className={cn("grid size-4 place-items-center rounded-sm text-xs font-bold leading-none", TONE_CLASS[STATUS_TONE[status]], status !== "confirmed" && status !== "missed" && status !== "skipped" && "border border-control-line bg-paper")}>
      {STATUS_GLYPH[status]}
    </span>
  );
}

/** История за 14 дней (ТЗ 6.1, `/reminders`): календарная сетка по местным дням близкого и отметки выбранного дня. */
export function HistoryGrid({ events, timeZone, rid, now }: {
  events: readonly ReminderEvent[];
  timeZone: string;
  rid: string;
  now?: Date;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const locale = i18n.language === "ky" ? "ky-KG" : "ru-RU";
  const currentTime = useReminderNow(now);
  const today = dayKey(new Date(currentTime), timeZone);
  const days = lastDays(today, HISTORY_DAYS);
  const byDay = groupByDay(events, timeZone);
  const [chosenDay, chooseDay] = useState<string | null>(null);
  const selected = chosenDay && days.includes(chosenDay) ? chosenDay : today;
  const confirm = useConfirmEvent(rid);
  const longDate = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dateOf = (key: string) => longDate.format(new Date(`${key}T00:00:00Z`));
  const selectedEvents = byDay.get(selected) ?? [];
  const statusLabel = (status: Status) => t(`family.reminders.history.status.${status}`);
  const summary = (list: readonly ReminderEvent[]) =>
    list.length === 0
      ? t("family.reminders.history.empty")
      : countByStatus(list).map(([status, count]) => t("family.reminders.history.count", { status: statusLabel(status), count })).join(", ");

  return (
    <section aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-4 rounded-md border border-line bg-paper p-4 sm:p-5">
      <h2 id={`${id}-title`} className="text-lg font-semibold">{t("family.reminders.history.title")}</h2>
      <p className="-mt-2 text-sm text-ink-muted">{t("family.reminders.history.hint")}</p>
      <ul aria-label={t("family.reminders.history.legend")} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {LEGEND.map((status) => (
          <li key={status} className="flex items-center gap-1.5">
            <Mark status={status} />
            {statusLabel(status)}
          </li>
        ))}
      </ul>
      <table className="w-full table-fixed border-separate border-spacing-1">
        <thead>
          <tr>
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <th key={day} scope="col" className="text-sm font-semibold text-ink-muted">
                <abbr title={t(`family.reminders.daysLong.${day}`)} className="no-underline">{t(`family.reminders.daysShort.${day}`)}</abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {calendarWeeks(days).map((week) => (
            <tr key={week.find(Boolean) ?? ""}>
              {week.map((key, index) => {
                if (!key) return <td key={`empty-${index}`} />;
                const list = byDay.get(key) ?? [];
                const tone = dayTone(list);
                const isToday = key === today;
                return (
                  <td key={key} className="p-0 align-top">
                    <button
                      type="button"
                      aria-pressed={selected === key}
                      aria-label={`${dateOf(key)}${isToday ? `, ${t("family.reminders.history.today")}` : ""}: ${summary(list)}`}
                      onClick={() => chooseDay(isToday ? null : key)}
                      className={cn(
                        "flex min-h-16 w-full flex-col items-center gap-1 rounded-md border-2 p-1 motion-safe:transition-colors motion-safe:duration-150",
                        tone ? TONE_CLASS[tone] : "bg-paper",
                        selected === key ? "border-ink" : isToday ? "border-lake" : "border-transparent hover:border-control-line",
                      )}
                    >
                      <span className={cn("text-sm tabular-nums", isToday && "font-bold")}>{Number(key.slice(8))}</span>
                      <span className="flex flex-wrap justify-center gap-0.5">
                        {list.slice(0, MAX_MARKS).map((event) => <Mark key={event.id} status={event.status} />)}
                        {list.length > MAX_MARKS && <span aria-hidden="true" className="text-xs">+{list.length - MAX_MARKS}</span>}
                      </span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <div aria-live="polite" className="flex flex-col gap-2">
        <h3 className="font-semibold">
          {dateOf(selected)}
          {selected === today && ` · ${t("family.reminders.history.today")}`}
        </h3>
        {selectedEvents.length === 0 ? (
          <p className="text-ink-muted">{t("family.reminders.history.none")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {selectedEvents.map((event) => {
              const at = time.format(new Date(event.scheduled_for));
              const note = event.status === "confirmed" && event.confirmed_by
                ? [t(event.confirmed_by === "family" ? "family.reminders.history.byFamily" : "family.reminders.history.byElder"), event.late && t("family.reminders.history.late")].filter(Boolean).join(", ")
                : null;
              return (
                <li key={event.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
                  <span className="flex min-w-0 items-center gap-2 wrap-anywhere">
                    <Mark status={event.status} />
                    <span>
                      <span className="font-semibold tabular-nums">{at}</span> — {event.title}
                      <span className="block text-sm text-ink-muted">
                        {statusLabel(event.status)}
                        {note && ` · ${note}`}
                      </span>
                    </span>
                  </span>
                  {canConfirm(event, currentTime) && (
                    <Button
                      variant="secondary"
                      size="compact"
                      aria-disabled={confirm.isPending || undefined}
                      aria-label={t("family.reminders.history.confirmLabel", { time: at, title: event.title })}
                      onClick={() => { if (!confirm.isPending) confirm.mutate(event.id); }}
                    >
                      {t("family.reminders.history.confirm")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {confirm.isError && (
          <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">
            {t(confirm.error instanceof ApiFailure && confirm.error.code === "EVENT_NOT_DUE" ? "family.reminders.history.notDue" : "family.reminders.history.confirmError")}
          </p>
        )}
      </div>
    </section>
  );
}
