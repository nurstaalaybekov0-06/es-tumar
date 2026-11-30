import createClient, { type Middleware } from "openapi-fetch";

import type { components, paths } from "./schema";

/** VITE_API_URL — «…/api» (ТЗ 14.1); пути в схеме уже начинаются с /api. */
export function apiOrigin(apiUrl: string = import.meta.env.VITE_API_URL ?? ""): string {
  return apiUrl.replace(/\/+$/, "").replace(/\/api$/, "");
}

export const api = createClient<paths>({ baseUrl: apiOrigin() });

export type Schemas = components["schemas"];
export type ApiError = Schemas["ErrorResponse"];

/** Запросы кабинета семьи: всё, кроме публичных маршрутов, телефона пожилого и служебных. */
export function isFamilyRequest(url: string): boolean {
  const { pathname } = new URL(url, "https://es.invalid");
  return (
    pathname.startsWith("/api/") &&
    !/^\/api\/(public|device|health|telegram)(\/|$)/.test(pathname)
  );
}

interface FamilyAuthHooks {
  /** Текущий access token Supabase (или null — запрос уйдёт без него и получит 401). */
  getAccessToken: () => Promise<string | null>;
  /** 401 от API: сессия недействительна — выйти и отправить на вход с возвратом. */
  onUnauthorized: () => void;
}

let hooks: FamilyAuthHooks | null = null;

export function setFamilyAuth(value: FamilyAuthHooks | null): void {
  hooks = value;
}

export const familyAuthMiddleware: Middleware = {
  async onRequest({ request }) {
    if (!hooks || !isFamilyRequest(request.url) || request.headers.has("Authorization")) return undefined;
    const token = await hooks.getAccessToken();
    if (token) request.headers.set("Authorization", `Bearer ${token}`);
    return request;
  },
  onResponse({ request, response }) {
    if (response.status === 401 && hooks && isFamilyRequest(request.url)) hooks.onUnauthorized();
    return undefined;
  },
};

api.use(familyAuthMiddleware);
