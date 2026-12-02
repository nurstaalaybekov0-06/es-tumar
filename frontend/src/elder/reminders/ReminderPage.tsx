import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router";

import type { Language } from "@/i18n";
import { playReminder, stopReminder } from "@/lib/reminderSound";

import { ElderLayout } from "../ElderLayout";
import { localClock, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import {
  confirmLabelKey,
  confirmReminder,
  dismissed,
  DISMISS_MS,
  genderContext,
  KIND_ICONS,
  MAX_PLAYS,
  type ReminderEvent,
  REPEAT_MS,
  snoozeReminder,
  todayQuery,
} from "./reminders";

const THANKS_MS = 2_000;

/** `/app/reminder/:eventId` — экран напоминания (ТЗ 8.7.4). */
export function ReminderPage() {
  const { eventId = "" } = useParams();
  const { t } = useTranslation();
  const today = useQuery(todayQuery);
  const { refetch } = today;
  // Событие могло появиться только что (демо-кнопка, push) — обновить список при открытии.
  useEffect(() => {
    void refetch();
  }, [eventId, refetch]);
  const me = useDeviceMe();
  const event = today.data?.events.find((e) => e.id === eventId);
  if (!event) {
    return (
      <ElderLayout>
        <p role="status" className="text-center text-elder-lg">
          {today.isFetching ? t("common.loading") : t("elder.error")}
        </p>
      </ElderLayout>
    );
  }
  return (
    <ReminderScreen
      key={event.id}
      event={event}
      gender={genderContext(me.data?.grammatical_gender ?? null)}
      zone={safeTimeZone(me.data?.timezone)}
    />
  );
}

export function ReminderScreen({ event, gender, zone }: {
  event: ReminderEvent;
  gender: "male" | "female" | undefined;
  zone: string;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<"ask" | "thanks">("ask");
  const answered = useRef(false);
  const open = event.status === "pending" || event.status === "notified";
  const lang = (i18n.language === "ky" ? "ky" : "ru") as Language;
  const spoken = [event.title, event.dose_note].filter(Boolean).join(". ");

  useEffect(() => {
    if (!open || phase !== "ask") return;
    let plays = 0;
    const play = () => {
      plays += 1;
      void playReminder({ voiceUrl: event.voice_url, kind: event.kind, text: spoken, lang });
    };
    play();
    const timer = window.setInterval(() => {
      if (plays >= MAX_PLAYS) window.clearInterval(timer);
      else play();
    }, REPEAT_MS);
    return () => {
      window.clearInterval(timer);
      stopReminder();
    };
  }, [event.id, event.kind, event.voice_url, lang, open, phase, spoken]);

  // Ушли «Домой» без ответа — наблюдатель не вернёт экран сразу же.
  useEffect(
    () => () => {
      if (!answered.current) dismissed.set(event.id, Date.now() + DISMISS_MS);
    },
    [event.id],
  );

  async function confirm() {
    answered.current = true;
    setPhase("thanks");
    stopReminder();
    await confirmReminder(event.id);
    void queryClient.invalidateQueries({ queryKey: todayQuery.queryKey });
    window.setTimeout(() => navigate("/app", { replace: true }), THANKS_MS);
  }

  async function later() {
    answered.current = true;
    stopReminder();
    // Без сети «Позже» действует хотя бы на этом телефоне.
    if (!(await snoozeReminder(event.id))) dismissed.set(event.id, Date.now() + DISMISS_MS);
    void queryClient.invalidateQueries({ queryKey: todayQuery.queryKey });
    navigate("/app", { replace: true });
  }

  if (phase === "thanks") {
    return (
      <ElderLayout>
        <p role="status" className="py-16 text-center text-elder-hero font-semibold text-primary">
          {t("elder.thanks")}
        </p>
      </ElderLayout>
    );
  }

  const at = localClock(new Date(event.scheduled_for), zone).text;
  return (
    <ElderLayout>
      <section aria-labelledby="reminder-title" className="flex flex-col items-center gap-4 text-center">
        <span aria-hidden="true" className="text-[96px] leading-none">{KIND_ICONS[event.kind]}</span>
        <p className="text-elder-lg tabular-nums">{at}</p>
        <h1 id="reminder-title" className="text-elder-h font-semibold wrap-anywhere">{event.title}</h1>
        {event.dose_note && <p className="text-elder-lg wrap-anywhere">{event.dose_note}</p>}
        {event.photo_url && (
          <img src={event.photo_url} alt={event.title} className="max-h-64 w-auto rounded-lg border-2 border-line object-contain" />
        )}
      </section>
      {open ? (
        <div className="flex flex-col gap-4">
          <BigButton size="large" onClick={() => void confirm()}>
            {t(confirmLabelKey(event.kind), { context: gender })} ✓
          </BigButton>
          <BigButton variant="neutral" onClick={() => void later()}>
            {t("reminders.later")}
          </BigButton>
        </div>
      ) : (
        <>
          <p role="status" className="text-center text-elder-lg font-semibold">
            {event.status === "confirmed" && event.confirmed_at
              ? t("reminders.done", { time: localClock(new Date(event.confirmed_at), zone).text })
              : t("reminders.missed")}
          </p>
          {event.status !== "confirmed" && (
            <BigButton size="large" onClick={() => void confirm()}>
              {t(confirmLabelKey(event.kind), { context: gender })} ✓
            </BigButton>
          )}
        </>
      )}
    </ElderLayout>
  );
}
