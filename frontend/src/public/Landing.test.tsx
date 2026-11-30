import "@/i18n";

import type { SupabaseClient } from "@supabase/supabase-js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { routes } from "@/app/routes";
import { setLanguage } from "@/i18n";
import { DEVICE_TOKEN_KEY } from "@/lib/session";
import { setSupabaseForTests } from "@/lib/supabase";

const FAMILY_SESSION_KEY = "sb-ref123-auth-token";
const familySession = JSON.stringify({ access_token: "access", refresh_token: "refresh", expires_at: 4_102_444_800 });

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

beforeEach(() => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://ref123.supabase.co");
  vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-key");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
  const session = { ...JSON.parse(familySession), user: { id: "u1" } };
  setSupabaseForTests({
    auth: {
      initialize: async () => ({ error: null }),
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: (callback: (event: string, value: typeof session) => void) => {
        callback("INITIAL_SESSION", session);
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  } as unknown as SupabaseClient);
});
afterEach(async () => {
  setSupabaseForTests(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await act(() => setLanguage("ru"));
  localStorage.clear();
});

describe("лендинг (ТЗ 7.1)", () => {
  it("фраза, три режима, три кнопки, дисклеймер и «Приватность»", async () => {
    renderAt("/");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Эс помогает заметить изменения и вовремя показать человека врачу" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Заметить",
      "Поддержать",
      "Занятия и общение",
    ]);
    expect(screen.getByRole("link", { name: "Бесплатно пройти тест часов" })).toHaveAttribute("href", "/test");
    expect(screen.getByRole("link", { name: "Я родственник — войти" })).toHaveAttribute("href", "/auth/login");
    expect(screen.getByRole("link", { name: "Это телефон пожилого человека — подключить" })).toHaveAttribute(
      "href",
      "/app/pair",
    );
    expect(
      screen.getByText(
        "Эс — не медицинское изделие и не ставит диагноз. Результаты помогают заметить изменения и вовремя обратиться к врачу.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Приватность" })).toHaveAttribute("href", "/privacy");
  });

  it("переключатель языка меняет тексты и <html lang>", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await user.click(await screen.findByRole("button", { name: "Кыргызча" }));
    expect(await screen.findByRole("link", { name: "Саат тестин акысыз өтүү" })).toBeInTheDocument();
    expect(screen.getByText(/Эс медициналык буюм эмес жана диагноз койбойт\./)).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ky");
    expect(screen.getByRole("button", { name: "Кыргызча" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Русский" }));
    expect(await screen.findByRole("link", { name: "Бесплатно пройти тест часов" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ru");
  });

  it("основные ссылки и переключатель языка доступны с клавиатуры", async () => {
    const user = userEvent.setup();
    const router = renderAt("/");
    await screen.findByRole("link", { name: "Бесплатно пройти тест часов" });
    for (const control of [
      screen.getByRole("button", { name: "Кыргызча" }),
      screen.getByRole("button", { name: "Русский" }),
      screen.getByRole("link", { name: "Бесплатно пройти тест часов" }),
      screen.getByRole("link", { name: "Я родственник — войти" }),
      screen.getByRole("link", { name: "Это телефон пожилого человека — подключить" }),
      screen.getByRole("button", { name: "Что увидел разбор" }),
      screen.getByRole("link", { name: "Приватность" }),
    ]) {
      await user.tab();
      expect(control).toHaveFocus();
    }
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Приватность" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/privacy");
  });

  it("в тексте лендинга нет запрещённых формулировок (ТЗ 11.4)", async () => {
    renderAt("/");
    await screen.findByRole("link", { name: "Бесплатно пройти тест часов" });
    const text = document.body.textContent ?? "";
    for (const word of ["деменц", "Альцгеймер", "болезн", "тренир", "защищ"]) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
  });
});

describe("умный редирект `/`", () => {
  it("телефон пожилого → /app", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    const router = renderAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("сессия семьи → /family", async () => {
    localStorage.setItem(FAMILY_SESSION_KEY, familySession);
    const router = renderAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/family"));
  });

  it("и токен, и сессия → /app; кабинет открывается напрямую", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    localStorage.setItem(FAMILY_SESSION_KEY, familySession);
    const router = renderAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    const direct = renderAt("/family");
    await waitFor(() => expect(direct.state.location.pathname).toBe("/family"));
  });

  it("ничего нет → лендинг", async () => {
    const router = renderAt("/");
    await screen.findByRole("link", { name: "Бесплатно пройти тест часов" });
    expect(router.state.location.pathname).toBe("/");
  });

  it("повреждённая сессия → лендинг", async () => {
    localStorage.setItem(FAMILY_SESSION_KEY, "{");
    const router = renderAt("/");
    await screen.findByRole("link", { name: "Бесплатно пройти тест часов" });
    expect(router.state.location.pathname).toBe("/");
  });

  it("браузер блокирует доступ к localStorage → лендинг", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Доступ запрещён", "SecurityError");
    });
    const router = renderAt("/");
    await screen.findByRole("link", { name: "Бесплатно пройти тест часов" });
    expect(router.state.location.pathname).toBe("/");
  });
});
