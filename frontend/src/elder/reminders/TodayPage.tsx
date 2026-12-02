import { useTranslation } from "react-i18next";

import { ElderLayout } from "../ElderLayout";
import { localClock, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import {
  canConfirm,
  confirmLabelKey,
  genderContext,
  KIND_ICONS,
  type ReminderEvent,
  useConfirmReminder,
  useReminderClock,
  useToday,
} from "./reminders";

/** `/app/today` — список, в котором отметка о лекарстве остаётся видна без сети (ТЗ 5.2). */
export function TodayPage() {
  const { t } = useTranslation();
  const today = useToday();
  const me = useDeviceMe();
  const zone = safeTimeZone(me.data?.timezone);
  const events = today.events ?? [];
  const now = useReminderClock() + today.skew;
  const confirm = useConfirmReminder();
  return (
    <ElderLayout>
      <h1 className="text-center text-elder-h font-semibold">{t("elder.todayTitle")}</h1>
      {today.isPending || today.readingMarks ? (
        <p role="status" className="text-center">{t("common.loading")}</p>
      ) : today.isError && !today.events ? (
        <>
          <p role="alert" className="text-center">{t("elder.error")}</p>
          <BigButton onClick={() => void today.refetch()}>{t("elder.retry")}</BigButton>
        </>
      ) : events.length === 0 ? (
        <p className="text-center text-elder-lg">{t("elder.todayEmpty")}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {events.map((event) => (
            <TodayRow
              key={event.id}
              event={event}
              zone={zone}
              onConfirm={canConfirm(event, now) ? () => confirm(event.id, today.skew) : undefined}
              gender={genderContext(me.data?.grammatical_gender ?? null)}
            />
          ))}
        </ul>
      )}
    </ElderLayout>
  );
}

function TodayRow({ event, zone, onConfirm, gender }: {
  event: ReminderEvent;
  zone: string;
  onConfirm?: () => void;
  gender: "male" | "female" | undefined;
}) {
  const { t } = useTranslation();
  const at = localClock(new Date(event.scheduled_for), zone).text;
  const status = event.status === "confirmed"
    ? {
      icon: "✓",
      text: event.confirmed_at
        ? t(event.markedOnPhone ? "reminders.doneLocal" : "reminders.done", {
          time: localClock(new Date(event.confirmed_at), zone).text,
        })
        : t("reminders.marked"),
      tone: "text-primary",
    }
    : event.status === "missed" || event.status === "skipped"
      ? { icon: "✗", text: t("reminders.missed"), tone: "text-ink" }
      : { icon: "⏳", text: t("reminders.soon"), tone: "text-ink" };
  return (
    <li className="flex flex-col gap-4 rounded-lg border-2 border-line p-4">
      <p className="flex items-center gap-3 text-elder-lg">
        <span aria-hidden="true">{KIND_ICONS[event.kind]}</span>
        <span className="font-semibold tabular-nums">{at}</span>
        <span className="min-w-0 wrap-anywhere">{event.title}</span>
      </p>
      <p role="status" className={`text-elder font-semibold ${status.tone}`}>
        <span aria-hidden="true">{status.icon} </span>
        {status.text}
      </p>
      {onConfirm && (
        <BigButton onClick={onConfirm}>
          {t(confirmLabelKey(event.kind), { context: gender })} ✓
        </BigButton>
      )}
    </li>
  );
}
