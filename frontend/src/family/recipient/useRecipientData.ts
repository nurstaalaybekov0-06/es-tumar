import { useQuery } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

/** Обзор близкого одним запросом (`GET /recipients/{rid}/overview`). */
export function useOverview(rid: string, lang: string) {
  return useQuery({
    queryKey: ["overview", rid, lang],
    queryFn: async (): Promise<Schemas["OverviewOut"]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}/overview", {
        params: { path: { rid }, query: { lang: lang === "ky" ? "ky" : "ru" } },
      });
      if (error || !data) throw new Error("overview");
      return data;
    },
  });
}
