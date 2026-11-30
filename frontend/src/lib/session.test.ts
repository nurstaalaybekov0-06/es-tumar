import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEVICE_TOKEN_KEY, hasDeviceToken, hasFamilySession, resolveHomeRedirect } from "./session";

const FAMILY_SESSION_KEY = "sb-abcdefgh-auth-token";
const familySession = { access_token: "access", refresh_token: "refresh", expires_at: 4_102_444_800 };

beforeEach(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://abcdefgh.supabase.co");
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe("resolveHomeRedirect (ТЗ 7.1)", () => {
  it.each([
    [{ hasDeviceToken: true, hasFamilySession: false }, "/app"],
    [{ hasDeviceToken: false, hasFamilySession: true }, "/family"],
    [{ hasDeviceToken: true, hasFamilySession: true }, "/app"],
    [{ hasDeviceToken: false, hasFamilySession: false }, null],
  ] as const)("%o → %s", (state, expected) => {
    expect(resolveHomeRedirect(state)).toBe(expected);
  });
});

describe("признаки устройства", () => {
  it("токен устройства: пустой или из пробелов не считается", () => {
    expect(hasDeviceToken()).toBe(false);
    localStorage.setItem(DEVICE_TOKEN_KEY, "   ");
    expect(hasDeviceToken()).toBe(false);
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok_abc");
    expect(hasDeviceToken()).toBe(true);
  });

  it("учитывает только сессию настроенного проекта Supabase", () => {
    expect(hasFamilySession()).toBe(false);
    localStorage.setItem("es.lang", "ru");
    localStorage.setItem(`${FAMILY_SESSION_KEY}-code-verifier`, "x");
    localStorage.setItem("sb-other-auth-token", JSON.stringify(familySession));
    expect(hasFamilySession()).toBe(false);
    localStorage.setItem(FAMILY_SESSION_KEY, JSON.stringify(familySession));
    expect(hasFamilySession()).toBe(true);
  });

  it.each([
    "",
    " ",
    " null ",
    "true",
    "[]",
    '"token"',
    "{",
    "{}",
    '{"access_token":"x"}',
    JSON.stringify({ ...familySession, refresh_token: " " }),
    JSON.stringify({ ...familySession, expires_at: "1" }),
  ])("игнорирует повреждённую сессию %j", (value) => {
    localStorage.setItem(FAMILY_SESSION_KEY, value);
    expect(hasFamilySession()).toBe(false);
  });

  it.each([undefined, "https://<ref>.supabase.co", "ftp://abcdefgh.supabase.co"])(
    "без корректного VITE_SUPABASE_URL (%s) игнорирует сохранённую сессию",
    (url) => {
      vi.stubEnv("VITE_SUPABASE_URL", url);
      localStorage.setItem(FAMILY_SESSION_KEY, JSON.stringify(familySession));
      expect(hasFamilySession()).toBe(false);
    },
  );

  it("считает истёкший access token с refresh token сессией для редиректа", () => {
    localStorage.setItem(FAMILY_SESSION_KEY, JSON.stringify({ ...familySession, expires_at: 1 }));
    expect(hasFamilySession()).toBe(true);
  });

  it("без ключа Supabase не перенаправляет с лендинга по старой сессии", () => {
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", undefined);
    localStorage.setItem(FAMILY_SESSION_KEY, JSON.stringify(familySession));
    expect(hasFamilySession()).toBe(false);
  });

  it("без доступа к хранилищу — считаем, что ничего нет", () => {
    expect(hasDeviceToken(null)).toBe(false);
    expect(hasFamilySession(null)).toBe(false);
  });

  it("ошибка getItem равнозначна отсутствию сохранённых данных", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Доступ запрещён", "SecurityError");
    });
    expect(hasDeviceToken()).toBe(false);
    expect(hasFamilySession()).toBe(false);
  });
});
