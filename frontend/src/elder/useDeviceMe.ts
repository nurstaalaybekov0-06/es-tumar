import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { api, type Schemas } from "@/api/client";
import { deviceToken } from "@/lib/deviceToken";

export const deviceMeKey = (version: number) => ["device", "me", version] as const;

export function useDeviceSession() {
  return useSyncExternalStore(deviceToken.subscribe, deviceToken.session);
}

/** Профиль телефона пожилого (`GET /device/me`). */
export function useDeviceMe() {
  const { token, version } = useDeviceSession();
  return useQuery({
    enabled: Boolean(token),
    networkMode: "always",
    queryKey: deviceMeKey(version),
    queryFn: async ({ signal }): Promise<Schemas["DeviceMe"]> => {
      if (!token) throw new Error("device-me");
      const { data, error } = await api.GET("/api/device/me", { headers: { "X-Device-Token": token }, signal });
      if (error || !data) throw new Error("device-me");
      return data;
    },
    staleTime: 60_000,
  });
}
