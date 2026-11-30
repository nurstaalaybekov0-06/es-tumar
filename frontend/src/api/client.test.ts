import createClient from "openapi-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFamilyAuthMiddleware, isFamilyRequest, setFamilyAuth } from "./client";
import type { paths } from "./schema";

const BASE = "https://api.example";

function clientWith(status: number) {
  const fetch = vi.fn(
    async (_request: Request) =>
      new Response(status === 200 ? "[]" : "{}", { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = createClient<paths>({ baseUrl: BASE, fetch });
  client.use(createFamilyAuthMiddleware(BASE));
  return { client, fetch };
}

function useSession(onUnauthorized = vi.fn()) {
  const controller = new AbortController();
  setFamilyAuth(async () => ({ token: "jwt-1", sessionSignal: controller.signal, onUnauthorized }));
  return controller;
}

afterEach(() => setFamilyAuth(null));

describe("API-клиент кабинета: JWT и 401 (ТЗ 4.1)", () => {
  it("отправляет JWT только в доверенный API семьи и выключает браузерный кеш и редиректы", async () => {
    useSession();
    const { client, fetch } = clientWith(200);
    await client.GET("/api/recipients");
    await client.GET("/api/health");
    await client.GET("/api/device/me", { headers: { "X-Device-Token": "device" } });
    await client.GET("/api/recipients", { baseUrl: "https://other.example" });
    const requests = fetch.mock.calls.map(([request]) => request);
    expect(requests.map((request) => request.headers.get("Authorization"))).toEqual(["Bearer jwt-1", null, null, null]);
    expect(requests[0]).toMatchObject({ cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
    expect(requests[2]?.headers.get("X-Device-Token")).toBe("device");
  });

  it("без сессии запрос уходит без заголовка", async () => {
    setFamilyAuth(async () => null);
    const { client, fetch } = clientWith(200);
    await client.GET("/api/recipients");
    expect(fetch.mock.calls[0]?.[0].headers.has("Authorization")).toBe(false);
  });

  it("401 относится только к запросу с JWT, поставленным клиентом", async () => {
    const onUnauthorized = vi.fn();
    useSession(onUnauthorized);
    const { client } = clientWith(401);
    await client.GET("/api/recipients");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await client.GET("/api/device/me");
    await client.GET("/api/recipients", { baseUrl: "https://other.example" });
    await client.GET("/api/recipients", { headers: { Authorization: "Bearer explicit" } });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("отличает семейные маршруты от публичных, устройства и служебных", () => {
    expect(isFamilyRequest("/api/recipients/1/overview")).toBe(true);
    expect(isFamilyRequest("/api/telegram/link-token")).toBe(true);
    expect(isFamilyRequest("/api/public/clock/score")).toBe(false);
    expect(isFamilyRequest("/api/device/me")).toBe(false);
    expect(isFamilyRequest("/api/internal/tick")).toBe(false);
    expect(isFamilyRequest("/api/telegram/webhook")).toBe(false);
    expect(isFamilyRequest("/api/dev/digit-samples")).toBe(false);
    expect(isFamilyRequest("/static/app.js")).toBe(false);
  });
});
