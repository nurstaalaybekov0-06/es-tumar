import { useEffect } from "react";
import { useLocation, useNavigate, useNavigation } from "react-router";

import { dismissed, dueEvent, useReminderClock, useToday } from "./reminders";

const PAUSED = /^\/app\/(reminder|check|practice|pair|setup|consent|help)(\/|$)/i;

export function useReminderWatcher(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const navigation = useNavigation();
  const paused = PAUSED.test(pathname);
  const today = useToday(!paused);
  const localNow = useReminderClock();
  const dueId = today.readingMarks || !today.events
    ? undefined
    : dueEvent(today.events, localNow + today.skew, dismissed, localNow)?.id;

  useEffect(() => {
    if (dueId && !paused && navigation.state === "idle") {
      void navigate(`/app/reminder/${dueId}`, { replace: true });
    }
  }, [dueId, navigate, navigation.state, paused]);
}

export function ReminderWatcher() {
  useReminderWatcher();
  return null;
}
