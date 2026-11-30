import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Outlet, useNavigate } from "react-router";

import { setDeviceAuth } from "@/api/client";
import { deviceToken } from "@/lib/deviceToken";
import { unlockAudio } from "@/lib/voice";

/** Корень `/app/*`: токен устройства в запросах, 401 → стереть токен → `/app/pair`, звук — с первого касания. */
export function ElderShell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => {
    setDeviceAuth({
      getToken: () => deviceToken.read(),
      onUnauthorized: () => {
        void deviceToken.clear().then(() => {
          queryClient.removeQueries({ queryKey: ["device"] });
          navigate("/app/pair", { replace: true });
        });
      },
    });
    return () => setDeviceAuth(null);
  }, [navigate, queryClient]);
  useEffect(() => {
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => window.removeEventListener("pointerdown", unlockAudio);
  }, []);
  return <Outlet />;
}
