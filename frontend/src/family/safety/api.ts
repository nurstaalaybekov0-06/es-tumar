import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";

import { safetyConfig } from "./safetyConfig";

export type LocationData = Schemas["LocationOut"];
export type RecipientPatch = Schemas["RecipientPatch"];
export type ChecklistsPatch = Schemas["ChecklistsPatch"];

export const locationKey = (rid: string) => ["location", rid] as const;

export function locationQuery(rid: string) {
  return queryOptions({
    queryKey: locationKey(rid),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/location", {
        params: { path: { rid }, query: { hours: safetyConfig.trackHours } },
        signal,
      });
      if (error || !data) throw new Error("location");
      return data;
    },
    refetchInterval: safetyConfig.locationRefreshMs,
  });
}

/**
 * История событий: те же страницы, что у ленты тревог (ключ `["alerts", rid, …]`), чтобы «Понятно»
 * в `AlertRow` обновляло и эту ленту. Показываем только первую страницу.
 */
export function historyQuery(rid: string, lang: "ru" | "ky") {
  return infiniteQueryOptions({
    queryKey: ["alerts", rid, "safety", lang] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/alerts", {
        params: { path: { rid }, query: { kind: [...safetyConfig.historyKinds], limit: safetyConfig.historyLimit, lang } },
        signal,
      });
      if (error || !data) throw new Error("history");
      return data;
    },
    getNextPageParam: () => undefined,
  });
}

export async function patchRecipient(rid: string, body: RecipientPatch) {
  const { data, error } = await api.PATCH("/api/recipients/{rid}", { params: { path: { rid } }, body });
  if (error || !data) throw new Error("patch");
  return data;
}

export async function patchChecklists(rid: string, body: ChecklistsPatch) {
  const { data, error } = await api.PATCH("/api/recipients/{rid}/checklists", { params: { path: { rid } }, body });
  if (error || !data) throw new Error("checklists");
  return data;
}

/** С этого момента точка «Где сейчас» устарела: приложение закрыто дольше порога (ТЗ 8.26). */
export function staleAt(at: string): number {
  return new Date(at).getTime() + safetyConfig.staleLocationMinutes * 60_000;
}

/** Ползунок принимает 100–2000 м; в базе допустимо до 5000 — показываем ближайшее значение шкалы. */
export function sliderRadius(value: number): number {
  const { min, max } = safetyConfig.radius;
  return Math.min(max, Math.max(min, value));
}
