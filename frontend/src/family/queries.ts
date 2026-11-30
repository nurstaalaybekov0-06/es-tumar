import { queryOptions } from "@tanstack/react-query";

import { api } from "@/api/client";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async ({ signal }) => {
    const { data, error } = await api.GET("/api/me", { signal });
    if (error || !data) throw new Error("me");
    return data;
  },
  staleTime: 30_000,
});
