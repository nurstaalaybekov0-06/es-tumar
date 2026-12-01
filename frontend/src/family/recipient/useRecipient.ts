import { queryOptions, useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

export function recipientKey(rid: string) {
  return ["recipient", rid] as const;
}

/** Профиль близкого (`GET /recipients/{rid}`); чужой — 404 → ошибка запроса. */
export function useRecipient(rid: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: recipientKey(rid),
    queryFn: async ({ signal }): Promise<Schemas["RecipientOut"]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("recipient");
      return data;
    },
  });
}

export function devicesQuery(rid: string) {
  return queryOptions({
    queryKey: ["devices", rid] as const,
    queryFn: async ({ signal }) => fetchDevices(rid, signal),
  });
}

export async function fetchDevices(rid: string, signal: AbortSignal) {
  const { data, error } = await api.GET("/api/recipients/{rid}/devices", { params: { path: { rid } }, signal });
  if (error || !data) throw new Error("devices");
  return data;
}
