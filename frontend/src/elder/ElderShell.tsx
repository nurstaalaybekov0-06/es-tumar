import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect } from "react";
import { Outlet } from "react-router";

import { setDeviceAuth } from "@/api/client";
import { clearFallAlarm } from "@/features/safety/fallAlarmStore";
import { setGeofenceState } from "@/features/safety/geofenceState";
import { deviceToken } from "@/lib/deviceToken";
import { outbox } from "@/lib/outbox";
import { unlockTone } from "@/elder/games/tone";
import { unlockAudio } from "@/lib/voice";

/** Корень `/app/*`: токен устройства в запросах, 401 → стереть токен → `/app/pair`, звук — с первого касания. */
export function ElderShell() {
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    setDeviceAuth({ getToken: deviceToken.read, onUnauthorized: deviceToken.clear });
    let current = deviceToken.read();
    const unsubscribe = deviceToken.subscribe(() => {
      const next = deviceToken.read();
      if (next === current) return;
      const previous = current;
      current = next;
      if (previous) void outbox().discard(previous).catch(() => undefined);
      if (next) void outbox().flush().catch(() => undefined);
      setGeofenceState(null);
      clearFallAlarm();
      queryClient.removeQueries({ queryKey: ["device"] });
    });
    return () => {
      unsubscribe();
      setDeviceAuth(null);
    };
  }, [queryClient]);
  // Outbox: повтор отложенных отправок при появлении сети и раз в минуту (ТЗ 5.4).
  useEffect(() => outbox().start(window, () => {
    void queryClient.invalidateQueries({ queryKey: ["device"] });
  }), [queryClient]);
  useEffect(() => {
    function detach() {
      window.removeEventListener("touchend", unlock, true);
      window.removeEventListener("click", unlock, true);
    }
    function unlock() {
      detach();
      unlockAudio();
      unlockTone(); // мягкий сигнал напоминания (ТЗ 8.7.2)
    }
    window.addEventListener("touchend", unlock, { capture: true, passive: true });
    window.addEventListener("click", unlock, true);
    return detach;
  }, []);
  return <Outlet />;
}
