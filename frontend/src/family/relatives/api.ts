/** Родные в кабинете: базовый список без фото (ТЗ 8.10.1, 10.3; задача 5.0). */
import { queryOptions } from "@tanstack/react-query";

import { api, type Schemas } from "@/api/client";
import { ApiFailure } from "@/family/reminders/api";

export type Relative = Schemas["RelativeOut"];
export type Relation = Relative["relation"];

export const RELATIONS: readonly Relation[] = [
  "grandson", "granddaughter", "son", "daughter", "daughter_in_law", "son_in_law",
  "brother", "sister", "spouse", "friend", "neighbor", "other",
];

export function relativesKey(rid: string) {
  return ["relatives", rid] as const;
}

export function relativesQuery(rid: string) {
  return queryOptions({
    queryKey: relativesKey(rid),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/relatives", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("relatives");
      return data;
    },
  });
}

function failure(response: Response, error: unknown): ApiFailure {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  return new ApiFailure(response.status, code);
}

export async function createRelative(rid: string, body: Schemas["RelativeCreate"]): Promise<Relative> {
  const { data, error, response } = await api.POST("/api/recipients/{rid}/relatives", { params: { path: { rid } }, body });
  if (error || !data) throw failure(response, error);
  return data;
}

export async function patchRelative(id: string, body: Schemas["RelativePatch"]): Promise<Relative> {
  const { data, error, response } = await api.PATCH("/api/relatives/{relative_id}", { params: { path: { relative_id: id } }, body });
  if (error || !data) throw failure(response, error);
  return data;
}

export async function deleteRelative(id: string): Promise<void> {
  const { error, response } = await api.DELETE("/api/relatives/{relative_id}", { params: { path: { relative_id: id } } });
  if (error || !response.ok) throw failure(response, error);
}
