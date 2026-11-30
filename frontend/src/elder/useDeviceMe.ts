import { useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

export const DEVICE_ME_KEY = ["device", "me"] as const;

/** Профиль телефона пожилого (`GET /device/me`). */
export function useDeviceMe({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: DEVICE_ME_KEY,
    queryFn: async (): Promise<Schemas["DeviceMe"]> => {
      const { data, error } = await api.GET("/api/device/me");
      if (error || !data) throw new Error("device-me");
      return data;
    },
    staleTime: 60_000,
  });
}
