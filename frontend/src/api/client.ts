import createClient from "openapi-fetch";

import type { components, paths } from "./schema";

/** VITE_API_URL — «…/api» (ТЗ 14.1); пути в схеме уже начинаются с /api. */
export function apiOrigin(apiUrl: string = import.meta.env.VITE_API_URL ?? ""): string {
  return apiUrl.replace(/\/+$/, "").replace(/\/api$/, "");
}

export const api = createClient<paths>({ baseUrl: apiOrigin() });

export type Schemas = components["schemas"];
export type ApiError = Schemas["ErrorResponse"];
