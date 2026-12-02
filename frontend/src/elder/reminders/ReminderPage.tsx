import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router";

import { playReminder, stopReminder } from "@/lib/reminderSound";
import { unlockAudio } from "@/lib/voice";

import { ElderLayout } from "../ElderLayout";
import { unlockTone } from "../games/tone";
import { localClock, safeTimeZone } from "../home/time";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe, useDeviceSession } from "../useDeviceMe";
import {
  canConfirm,
  confirmLabelKey,
  dismissed,
  DISMISS_MS,
  genderContext,
  KIND_ICONS,
  MAX_PLAYS,
  type ReminderEvent,
  REPEAT_MS,
  snoozeReminder,
  todayKey,
  useConfirmReminder,
  useReminderClock,
  useToday,
} from "./reminders";

const THANKS_MS = 2_000;

export function ReminderPage() {
  const { eventId } = useParams();
  const { t } = useTranslation();
  const today = useToday();
  const { refetch } = today;
  useEffect(() => { void refetch(); }, [eventId, refetch]);
  const me = useDeviceMe();
  const event = today.events?.find((candidate) => candidate.id === eventId);
  if (!event || today.readingMarks) {
    return (
      <ElderLayout>
        <p role="status" className="text-center text-elder-lg">
          {today.isFetching || today.readingMarks ? t("common.loading") : t("elder.error")}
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
      skew={today.skew}
    />
  );
}

export function ReminderScreen({ event, gender, zone, skew = 0 }: {
  event: ReminderEvent;
  gender: "male" | "female" | undefined;
  zone: string;
  skew?: number;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { token } = useDeviceSession();
  const mark = useConfirmReminder();
  const [thanks, setThanks] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const answered = useRef(false);
  const now = useReminderClock() + skew;
  const open = event.status === "pending" || event.status === "notified";
  const due = open && Date.parse(event.scheduled_for) <= now
    && (!event.snoozed_until || Date.parse(event.snoozed_until) <= now);

  async function play() {
    const result = await playReminder({
      voiceUrl: event.voice_url,
      kind: event.kind,
      text: [event.title, event.dose_note].filter(Boolean).join(". "),
      lang: i18n.language === "ky" ? "ky" : "ru",
    });
    if (result) setNeedsGesture(result === "unavailable");
  }
  const autoPlay = useEffectEvent(play);
  useEffect(() => {
    if (!due || thanks) return;
    let plays = 0;
    let timer: number;
    const repeat = () => {
      if (answered.current) return;
      void autoPlay();
      plays += 1;
      if (plays < MAX_PLAYS) timer = window.setTimeout(repeat, REPEAT_MS);
    };
    repeat();
    return () => {
      window.clearTimeout(timer);
      stopReminder();
    };
  }, [due, event.id, thanks]);

  useLayoutEffect(() => () => {
    if (!answered.current) dismissed.set(event.id, Date.now() + DISMISS_MS);
  }, [event.id]);
  useEffect(() => {
    if (!thanks) return;
    const timer = window.setTimeout(() => { void navigate("/app", { replace: true }); }, THANKS_MS);
    return () => window.clearTimeout(timer);
  }, [navigate, thanks]);

  function confirm() {
    if (answered.current) return;
    answered.current = true;
    stopReminder();
    setThanks(true);
    mark(event.id, skew);
  }

  function later() {
    if (answered.current) return;
    answered.current = true;
    stopReminder();
    dismissed.set(event.id, Date.now() + DISMISS_MS);
    void snoozeReminder(event.id, token)
      .then(() => queryClient.invalidateQueries({ queryKey: todayKey }))
      .catch(() => undefined);
    void navigate("/app", { replace: true });
  }

  if (thanks) {
    return (
      <ElderLayout>
        <p role="status" className="py-16 text-center text-elder-hero font-semibold text-primary">
          {t("elder.thanks")}
        </p>
      </ElderLayout>
    );
  }

  const confirmedText = event.confirmed_at
    ? t(event.markedOnPhone ? "reminders.doneLocal" : "reminders.done", {
      time: localClock(new Date(event.confirmed_at), zone).text,
    })
    : t("reminders.marked");

  return (
    <ElderLayout>
      <section aria-labelledby="reminder-title" className="flex flex-col items-center gap-4 text-center">
        <span aria-hidden="true" className="text-[96px] leading-none">{KIND_ICONS[event.kind]}</span>
        <p className="text-elder-lg tabular-nums">{localClock(new Date(event.scheduled_for), zone).text}</p>
        <h1 id="reminder-title" className="text-elder-h font-semibold wrap-anywhere">{event.title}</h1>
        {event.dose_note && <p className="text-elder-lg wrap-anywhere">{event.dose_note}</p>}
        {event.photo_url && (
          <img src={event.photo_url} alt={event.title} className="max-h-64 w-auto rounded-lg border-2 border-line object-contain" />
        )}
      </section>
      {!open && (
        <p role="status" className="text-center text-elder-lg font-semibold">
          {event.status === "confirmed" ? confirmedText : t("reminders.missed")}
        </p>
      )}
      {canConfirm(event, now) && (
        <BigButton size="large" onClick={confirm}>
          {t(confirmLabelKey(event.kind), { context: gender })} ✓
        </BigButton>
      )}
      {open && <BigButton variant="neutral" onClick={later}>{t("reminders.later")}</BigButton>}
      {due && needsGesture && (
        <BigButton variant="neutral" onClick={() => {
          unlockAudio();
          unlockTone();
          void play();
        }}>
          {t("reminders.listen")}
        </BigButton>
      )}
    </ElderLayout>
  );
}
