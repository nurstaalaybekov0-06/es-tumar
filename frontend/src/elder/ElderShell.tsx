import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect } from "react";
import { Outlet } from "react-router";

import { setDeviceAuth } from "@/api/client";
import { deviceToken } from "@/lib/deviceToken";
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
      current = next;
      queryClient.removeQueries({ queryKey: ["device"] });
    });
    return () => {
      unsubscribe();
      setDeviceAuth(null);
    };
  }, [queryClient]);
  useEffect(() => {
    function detach() {
      window.removeEventListener("touchend", unlock, true);
      window.removeEventListener("click", unlock, true);
    }
    function unlock() {
      detach();
      unlockAudio();
    }
    window.addEventListener("touchend", unlock, { capture: true, passive: true });
    window.addEventListener("click", unlock, true);
    return detach;
  }, []);
  return <Outlet />;
}
