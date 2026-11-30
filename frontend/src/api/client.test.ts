import createClient from "openapi-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";

import { deviceAuthMiddleware, familyAuthMiddleware, isDeviceRequest, isFamilyRequest, setDeviceAuth, setFamilyAuth } from "./client";
import type { paths } from "./schema";

function clientWith(status: number) {
  const fetch = vi.fn(
    async (_request: Request) =>
      new Response(status === 200 ? "[]" : "{}", { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = createClient<paths>({ baseUrl: "https://api.example", fetch });
  client.use(familyAuthMiddleware);
  return { client, fetch };
}

afterEach(() => setFamilyAuth(null));

describe("API-клиент кабинета: JWT и 401 (ТЗ 4.1)", () => {
  it("добавляет Bearer к запросам кабинета и не трогает публичные и телефон пожилого", async () => {
    setFamilyAuth({ getAccessToken: async () => "jwt-1", onUnauthorized: vi.fn() });
    const { client, fetch } = clientWith(200);
    await client.GET("/api/recipients");
    await client.GET("/api/health");
    await client.GET("/api/device/me");
    const headers = fetch.mock.calls.map(([request]) => request.headers.get("Authorization"));
    expect(headers).toEqual(["Bearer jwt-1", null, null]);
  });

  it("без сессии запрос уходит без заголовка", async () => {
    setFamilyAuth({ getAccessToken: async () => null, onUnauthorized: vi.fn() });
    const { client, fetch } = clientWith(200);
    await client.GET("/api/recipients");
    expect(fetch.mock.calls[0]?.[0].headers.has("Authorization")).toBe(false);
  });

  it("401 от API кабинета вызывает выход и вход с возвратом; 401 телефона — нет", async () => {
    const onUnauthorized = vi.fn();
    setFamilyAuth({ getAccessToken: async () => "stale", onUnauthorized });
    const { client } = clientWith(401);
    await client.GET("/api/recipients");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await client.GET("/api/device/me");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("отличает пути кабинета", () => {
    expect(isFamilyRequest("https://x/api/recipients/1/overview")).toBe(true);
    expect(isFamilyRequest("https://x/api/public/clock/score")).toBe(false);
    expect(isFamilyRequest("https://x/api/devices")).toBe(true); // /devices ≠ /device
    expect(isFamilyRequest("https://x/static/app.js")).toBe(false);
  });
});

describe("API-клиент телефона пожилого: X-Device-Token и 401 (задача 2.7)", () => {
  it("добавляет токен устройства к /api/device/*, кроме привязки", async () => {
    setDeviceAuth({ getToken: () => "dev-1", onUnauthorized: vi.fn() });
    const fetch = vi.fn(async (_request: Request) => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
    const client = createClient<paths>({ baseUrl: "https://api.example", fetch });
    client.use(deviceAuthMiddleware);
    await client.GET("/api/device/me");
    await client.POST("/api/device/pair", { body: { code: "123456" } });
    await client.GET("/api/recipients");
    expect(fetch.mock.calls.map(([r]) => r.headers.get("X-Device-Token"))).toEqual(["dev-1", null, null]);
    setDeviceAuth(null);
  });

  it("401 на запрос устройства вызывает сброс токена; на привязку — нет", async () => {
    const onUnauthorized = vi.fn();
    setDeviceAuth({ getToken: () => "revoked", onUnauthorized });
    const fetch = vi.fn(async (_request: Request) => new Response("{}", { status: 401, headers: { "Content-Type": "application/json" } }));
    const client = createClient<paths>({ baseUrl: "https://api.example", fetch });
    client.use(deviceAuthMiddleware);
    await client.GET("/api/device/me");
    await client.POST("/api/device/pair", { body: { code: "123456" } });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    setDeviceAuth(null);
  });

  it("отличает пути телефона", () => {
    expect(isDeviceRequest("https://x/api/device/me")).toBe(true);
    expect(isDeviceRequest("https://x/api/device/pair")).toBe(false);
    expect(isDeviceRequest("https://x/api/devices")).toBe(false);
  });
});
