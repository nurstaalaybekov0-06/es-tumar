import createClient from "openapi-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDeviceAuthMiddleware,
  createFamilyAuthMiddleware,
  isDeviceRequest,
  isFamilyRequest,
  setDeviceAuth,
  setFamilyAuth,
} from "./client";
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
    expect(isFamilyRequest("/api/reminders/1/photo")).toBe(true);
    expect(isFamilyRequest("/api/reminder-events/1/confirm")).toBe(true);
    expect(isFamilyRequest("/api/device/reminder-events/1/confirm")).toBe(false);
    expect(isFamilyRequest("/api/messages/1")).toBe(true);
    expect(isFamilyRequest("/api/relatives/1")).toBe(true);
    expect(isFamilyRequest("/api/device/messages/1/played")).toBe(false);
    expect(isFamilyRequest("/api/public/clock/score")).toBe(false);
    expect(isFamilyRequest("/api/device/me")).toBe(false);
    expect(isFamilyRequest("/api/internal/tick")).toBe(false);
    expect(isFamilyRequest("/api/telegram/webhook")).toBe(false);
    expect(isFamilyRequest("/api/dev/digit-samples")).toBe(false);
    expect(isFamilyRequest("/static/app.js")).toBe(false);
  });
});

function deviceClient(status: number) {
  const fetch = vi.fn(
    async (_request: Request) =>
      new Response("{}", { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = createClient<paths>({ baseUrl: BASE, fetch });
  client.use(createDeviceAuthMiddleware(BASE));
  return { client, fetch };
}

describe("API-клиент телефона пожилого: X-Device-Token и 401 (задача 2.7)", () => {
  afterEach(() => setDeviceAuth(null));

  it("добавляет токен устройства к /api/device/*, кроме привязки и чужих адресов", async () => {
    setDeviceAuth({ getToken: () => "dev-1", onUnauthorized: vi.fn() });
    const { client, fetch } = deviceClient(200);
    await client.GET("/api/device/me");
    await client.POST("/api/device/pair", { body: { code: "123456" } });
    await client.GET("/api/recipients");
    expect(fetch.mock.calls.map(([r]) => r.headers.get("X-Device-Token"))).toEqual(["dev-1", null, null]);
    expect(fetch.mock.calls[0]?.[0]).toMatchObject({ cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
    const foreign = createClient<paths>({ baseUrl: "https://evil.example", fetch });
    foreign.use(createDeviceAuthMiddleware(BASE));
    await foreign.GET("/api/device/me");
    expect(fetch.mock.calls.at(-1)?.[0].headers.get("X-Device-Token")).toBeNull();
    await foreign.GET("/api/device/me", { headers: { "X-Device-Token": "dev-1" } });
    expect(fetch.mock.calls.at(-1)?.[0].headers.get("X-Device-Token")).toBeNull();
  });

  it("401 на запрос устройства вызывает сброс токена; на привязку — нет", async () => {
    const onUnauthorized = vi.fn();
    setDeviceAuth({ getToken: () => "revoked", onUnauthorized });
    const { client } = deviceClient(401);
    await client.GET("/api/device/me");
    await client.POST("/api/device/pair", { body: { code: "123456" } });
    expect(onUnauthorized).toHaveBeenCalledExactlyOnceWith("revoked");
  });

  it("ответ старой сессии не сбрасывает новый токен, а старое согласие не отправляет", async () => {
    let token = "old";
    const onUnauthorized = vi.fn();
    setDeviceAuth({ getToken: () => token, onUnauthorized });
    const { client, fetch } = deviceClient(401);
    let reply!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    const pending = client.GET("/api/device/me");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    token = "new";
    reply(new Response("{}", { status: 401 }));
    await pending;
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(client.POST("/api/device/consent", { headers: { "X-Device-Token": "old" } }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("отличает пути телефона", () => {
    expect(isDeviceRequest("/api/device/me")).toBe(true);
    expect(isDeviceRequest("/api/device/pair")).toBe(false);
    expect(isDeviceRequest("/api/devices")).toBe(false);
  });
});
