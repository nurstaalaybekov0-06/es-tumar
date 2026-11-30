import { useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

export function recipientKey(rid: string) {
  return ["recipient", rid] as const;
}

/** Профиль близкого (`GET /recipients/{rid}`); чужой — 404 → ошибка запроса. */
export function useRecipient(rid: string) {
  return useQuery({
    queryKey: recipientKey(rid),
    queryFn: async (): Promise<Schemas["RecipientOut"]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}", { params: { path: { rid } } });
      if (error || !data) throw new Error("recipient");
      return data;
    },
  });
}
