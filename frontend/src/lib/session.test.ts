import { afterEach, describe, expect, it } from "vitest";

import { DEVICE_TOKEN_KEY, hasDeviceToken, hasFamilySession, resolveHomeRedirect } from "./session";

afterEach(() => localStorage.clear());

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

  it("сессия семьи — ключ supabase-js sb-<ref>-auth-token", () => {
    expect(hasFamilySession()).toBe(false);
    localStorage.setItem("es.lang", "ru");
    localStorage.setItem("sb-abcd-auth-token-code-verifier", "x");
    expect(hasFamilySession()).toBe(false);
    localStorage.setItem("sb-abcdefgh-auth-token", "null");
    expect(hasFamilySession()).toBe(false);
    localStorage.setItem("sb-abcdefgh-auth-token", '{"access_token":"x"}');
    expect(hasFamilySession()).toBe(true);
  });

  it("без доступа к хранилищу — считаем, что ничего нет", () => {
    expect(hasDeviceToken(null)).toBe(false);
    expect(hasFamilySession(null)).toBe(false);
  });
});
