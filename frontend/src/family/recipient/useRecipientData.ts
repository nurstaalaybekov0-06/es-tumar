import { queryOptions, useQuery } from "@tanstack/react-query";
import { useOutletContext } from "react-router";

import { api, type Schemas } from "@/api/client";

export function useRecipientLayout() {
  return useOutletContext<{ overview: ReturnType<typeof useOverview> }>();
}

export function clockTestsQuery(rid: string) {
  return queryOptions({
    queryKey: ["clock-tests", rid],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/clock-tests", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("clock-tests");
      return data;
    },
  });
}

export function overviewKey(rid: string) {
  return ["overview", rid] as const;
}

/** Обзор близкого одним запросом (`GET /recipients/{rid}/overview`). */
export function useOverview(rid: string, lang: string, enabled: boolean) {
  const locale = lang === "ky" ? "ky" : "ru";
  return useQuery({
    enabled,
    queryKey: [...overviewKey(rid), locale],
    queryFn: async ({ signal }): Promise<Schemas["OverviewOut"]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}/overview", {
        params: { path: { rid }, query: { lang: locale } }, signal,
      });
      if (error || !data) throw new Error("overview");
      return data;
    },
  });
}
