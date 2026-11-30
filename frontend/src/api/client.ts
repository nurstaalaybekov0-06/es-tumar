import createClient, { type Middleware } from "openapi-fetch";

import type { components, paths } from "./schema";

/** VITE_API_URL — «…/api» (ТЗ 14.1); пути в схеме уже начинаются с /api. */
export function apiOrigin(apiUrl: string = import.meta.env.VITE_API_URL ?? ""): string {
  return apiUrl.replace(/\/+$/, "").replace(/\/api$/, "");
}

export type Schemas = components["schemas"];
export type ApiError = Schemas["ErrorResponse"];

/** Только маршруты с авторизацией F/O (ТЗ 10). */
export function isFamilyRequest(pathname: string): boolean {
  return /^\/api\/(me|recipients|invites|sessions|questionnaires|journal|alerts|clock-tests)(\/|$)/.test(pathname) ||
    /^\/api\/telegram\/(link|link-token)$/.test(pathname);
}

interface FamilyCredentials {
  token: string;
  sessionSignal: AbortSignal;
  onUnauthorized: () => void;
}

type GetFamilyCredentials = () => Promise<FamilyCredentials | null>;
let getCredentials: GetFamilyCredentials | null = null;

export function setFamilyAuth(value: GetFamilyCredentials | null): void {
  getCredentials = value;
}

export function createFamilyAuthMiddleware(baseUrl: string): Middleware {
  const trustedOrigin = new URL(baseUrl || "/", window.location.origin).origin;
  const authorizedRequests = new WeakMap<Request, FamilyCredentials>();
  return {
    async onRequest({ request, schemaPath }) {
      const url = new URL(request.url);
      if (url.origin !== trustedOrigin || !isFamilyRequest(schemaPath) || !isFamilyRequest(url.pathname)) return;
      // Проверяем также декодированный путь, по которому API маршрутизирует запрос.
      const decoded = decodeURIComponent(url.pathname);
      if (decoded.split("/").length !== url.pathname.split("/").length || decoded.includes("\\")) return;
      const privateRequest = new Request(request, { cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
      const readCredentials = getCredentials;
      if (!readCredentials || privateRequest.headers.has("Authorization")) return privateRequest;
      const auth = await readCredentials();
      privateRequest.signal.throwIfAborted();
      if (auth && readCredentials === getCredentials) {
        auth.sessionSignal.throwIfAborted();
        privateRequest.headers.set("Authorization", `Bearer ${auth.token}`);
        authorizedRequests.set(privateRequest, auth);
      }
      return privateRequest;
    },
    onResponse({ request, response }) {
      const auth = authorizedRequests.get(request);
      if (!auth) return;
      auth.sessionSignal.throwIfAborted();
      if (response.status === 401) auth.onUnauthorized();
    },
  };
}

/** Запросы телефона пожилого: `/api/device/*`, кроме привязки по коду (ТЗ 10.6). */
export function isDeviceRequest(pathname: string): boolean {
  return pathname.startsWith("/api/device/") && !/^\/api\/device\/pair\/?$/.test(pathname);
}

interface DeviceAuthHooks {
  getToken: () => string | null;
  /** 401: токен отозван или стёрт — стереть копии и перейти на `/app/pair`. */
  onUnauthorized: () => void;
}

let deviceHooks: DeviceAuthHooks | null = null;

export function setDeviceAuth(value: DeviceAuthHooks | null): void {
  deviceHooks = value;
}

/** `X-Device-Token` — только нашему API и только к `/api/device/*`; 401 → стереть токен. */
export function createDeviceAuthMiddleware(baseUrl: string): Middleware {
  const trustedOrigin = new URL(baseUrl || "/", window.location.origin).origin;
  const authorizedRequests = new WeakSet<Request>();
  return {
    onRequest({ request }) {
      const url = new URL(request.url);
      if (url.origin !== trustedOrigin || !isDeviceRequest(url.pathname) || request.headers.has("X-Device-Token")) return;
      const token = deviceHooks?.getToken();
      if (!token) return;
      const privateRequest = new Request(request, { cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
      privateRequest.headers.set("X-Device-Token", token);
      authorizedRequests.add(privateRequest);
      return privateRequest;
    },
    onResponse({ request, response }) {
      if (response.status === 401 && authorizedRequests.has(request)) deviceHooks?.onUnauthorized();
    },
  };
}

const apiBaseUrl = new URL(apiOrigin() || "/", window.location.origin).href;
export const api = createClient<paths>({ baseUrl: apiBaseUrl, fetch: (request) => fetch(request) });
api.use(createFamilyAuthMiddleware(apiBaseUrl));
export const deviceAuthMiddleware = createDeviceAuthMiddleware(apiBaseUrl);
api.use(deviceAuthMiddleware);
