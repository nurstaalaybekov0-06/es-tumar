import { useTranslation } from "react-i18next";

import { localClock } from "../home/time";
import { BigLink } from "../ui/BigButton";
import { allDone, nextEvent, type ReminderEvent } from "./reminders";

export function NextReminderCard({ events, now, zone }: { events: ReminderEvent[]; now: Date; zone: string }) {
  const { t } = useTranslation();
  const next = nextEvent(events, now.getTime());
  return (
    <BigLink to="/app/today" variant="neutral" className="wrap-anywhere">
      {next
        ? t("elder.nextReminder", { time: localClock(new Date(next.scheduled_for), zone).text, title: next.title })
        : allDone(events, now.getTime()) ? `${t("elder.allDone")} ✓` : t("elder.todayTitle")}
    </BigLink>
  );
}
