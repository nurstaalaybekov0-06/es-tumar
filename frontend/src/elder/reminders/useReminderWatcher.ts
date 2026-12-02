import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { dismissed, dueEvent, LOCAL_CHECK_MS, todayQuery } from "./reminders";

/** Не прерывать: сам экран напоминания, проверку и занятия (их результат важнее нескольких минут). */
const PAUSED = /^\/app\/(reminder|check|practice|pair|setup|consent)(\/|$)/;

/**
 * ТЗ 8.7.4: при открытом приложении раз в 60 с `GET /device/today` и локальная проверка каждые 15 с.
 * Наступило неотмеченное событие без активного «Позже» → `/app/reminder/:eventId`.
 */
export function useReminderWatcher(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const paused = PAUSED.test(pathname);
  const today = useQuery({ ...todayQuery, enabled: !paused });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), LOCAL_CHECK_MS);
    return () => window.clearInterval(timer);
  }, []);
  // Часы телефона могут спешить или отставать — сверяемся со временем сервера.
  const skew = today.data ? Date.parse(today.data.server_time) - today.dataUpdatedAt : 0;
  const due = today.data ? dueEvent(today.data.events, now + skew, dismissed) : undefined;
  const dueId = due?.id;
  useEffect(() => {
    if (dueId && !paused) navigate(`/app/reminder/${dueId}`);
  }, [dueId, navigate, paused]);
}

export function ReminderWatcher() {
  useReminderWatcher();
  return null;
}
