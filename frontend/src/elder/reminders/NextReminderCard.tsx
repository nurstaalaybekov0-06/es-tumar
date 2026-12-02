import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { localClock } from "../home/time";
import { allDone, nextEvent, type ReminderEvent } from "./reminders";

/** Карточка на главном экране (ТЗ 5.2): следующее напоминание или «все выполнены ✓». Тап → `/app/today`. */
export function NextReminderCard({ events, now, zone }: { events: ReminderEvent[]; now: Date; zone: string }) {
  const { t } = useTranslation();
  const next = nextEvent(events, now.getTime());
  if (!next && !allDone(events, now.getTime())) return null;
  return (
    <Link to="/app/today" className="block rounded-lg border-2 border-ink bg-paper p-4 text-center text-elder-lg font-semibold">
      {next
        ? t("elder.nextReminder", { time: localClock(new Date(next.scheduled_for), zone).text, title: next.title })
        : `${t("elder.allDone")} ✓`}
    </Link>
  );
}
