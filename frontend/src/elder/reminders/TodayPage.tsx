import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ElderLayout } from "../ElderLayout";
import { localClock, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import {
  CONFIRM_AHEAD_MS,
  confirmLabelKey,
  confirmReminder,
  genderContext,
  KIND_ICONS,
  type ReminderEvent,
  todayQuery,
} from "./reminders";

/** `/app/today` — напоминания на сегодня (ТЗ 5.2): главное — не выпить таблетки дважды. */
export function TodayPage() {
  const { t } = useTranslation();
  const today = useQuery(todayQuery);
  const me = useDeviceMe();
  const zone = safeTimeZone(me.data?.timezone);
  const events = today.data?.events ?? [];
  const [openedAt] = useState(() => Date.now());
  return (
    <ElderLayout>
      <h1 className="text-center text-elder-h font-semibold">{t("elder.todayTitle")}</h1>
      {today.isPending ? (
        <p role="status" className="text-center">{t("common.loading")}</p>
      ) : events.length === 0 ? (
        <p className="text-center text-elder-lg">{t("elder.todayEmpty")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {events.map((event) => (
            <TodayRow key={event.id} event={event} zone={zone} now={openedAt} gender={genderContext(me.data?.grammatical_gender ?? null)} />
          ))}
        </ul>
      )}
    </ElderLayout>
  );
}

function TodayRow({ event, zone, now, gender }: {
  event: ReminderEvent;
  zone: string;
  now: number;
  gender: "male" | "female" | undefined;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const at = localClock(new Date(event.scheduled_for), zone).text;
  const confirmed = event.status === "confirmed";
  const status = confirmed && event.confirmed_at
    ? { icon: "✓", text: t("reminders.done", { time: localClock(new Date(event.confirmed_at), zone).text }), tone: "text-primary" }
    : event.status === "missed"
      ? { icon: "✗", text: t("reminders.missed"), tone: "text-danger" }
      : { icon: "⏳", text: t("reminders.soon"), tone: "text-ink" };
  async function confirm() {
    await confirmReminder(event.id);
    // Без сети отметка ждёт в outbox — показываем её сразу.
    queryClient.setQueryData(todayQuery.queryKey, (data) =>
      data && {
        ...data,
        events: data.events.map((e) => (e.id === event.id ? { ...e, status: "confirmed" as const, confirmed_at: new Date().toISOString() } : e)),
      },
    );
    void queryClient.invalidateQueries({ queryKey: todayQuery.queryKey });
  }
  return (
    <li className="flex flex-col gap-3 rounded-lg border-2 border-line p-4">
      <p className="flex items-center gap-3 text-elder-lg">
        <span aria-hidden="true">{KIND_ICONS[event.kind]}</span>
        <span className="font-semibold tabular-nums">{at}</span>
        <span className="wrap-anywhere">{event.title}</span>
      </p>
      <p className={`text-elder font-semibold ${status.tone}`}>
        <span aria-hidden="true">{status.icon} </span>
        {status.text}
      </p>
      {!confirmed && event.status !== "skipped" && event.requires_confirmation && Date.parse(event.scheduled_for) <= now + CONFIRM_AHEAD_MS && (
        <BigButton onClick={() => void confirm()}>
          {t(confirmLabelKey(event.kind), { context: gender })} ✓
        </BigButton>
      )}
    </li>
  );
}
