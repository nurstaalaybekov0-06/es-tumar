import { describe, expect, it } from "vitest";

import { loginPath, safeReturnTo } from "./returnTo";

describe("safeReturnTo — возврат после входа только внутрь приложения", () => {
  it.each([
    ["/family/account", "/family/account"],
    ["/invite/abc_DEF-123", "/invite/abc_DEF-123"],
    ["%2Ffamily%2Fx%3Ftab%3D1", "/family/x?tab=1"],
    ["/family?tab=alerts#top", "/family?tab=alerts#top"],
    ["/family?tab=a%26b%3Dc#top", "/family?tab=a%26b%3Dc#top"],
  ])("%s → %s", (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });

  it.each([
    null,
    "",
    "https://evil.example/family",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "/javascript:alert(1)",
    "family",
    "/auth/login",
    "/auth",
    "/auth?next=%2Ffamily",
    "/AUTH/reset",
    "/family/../auth/login",
    "%E0%A4%A",
    "/fam\nily",
  ])("%s → /family", (input) => {
    expect(safeReturnTo(input)).toBe("/family");
  });

  it("строит ссылку на вход с безопасным next", () => {
    expect(loginPath("/invite/tok")).toBe("/auth/login?next=%2Finvite%2Ftok");
    expect(loginPath("https://evil.example")).toBe("/auth/login");
    expect(loginPath()).toBe("/auth/login");
  });
});
