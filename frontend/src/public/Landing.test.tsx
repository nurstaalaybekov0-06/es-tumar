import "@/i18n";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { routes } from "@/app/routes";
import { setLanguage } from "@/i18n";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(async () => {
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
    expect(screen.getByText(/не медицинское изделие и не ставит диагноз/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Приватность" })).toHaveAttribute("href", "/privacy");
  });

  it("переключатель языка меняет тексты и <html lang>", async () => {
    const user = userEvent.setup();
    renderAt("/");
    await user.click(await screen.findByRole("button", { name: "Кыргызча" }));
    expect(await screen.findByRole("link", { name: "Саат тестин акысыз өтүү" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ky");
    expect(screen.getByRole("button", { name: "Кыргызча" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Русский" }));
    expect(await screen.findByRole("link", { name: "Бесплатно пройти тест часов" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("ru");
  });

  it("в тексте лендинга нет запрещённых формулировок (ТЗ 11.4)", async () => {
    renderAt("/");
    await screen.findByRole("heading", { level: 1 });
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
  });

  it("сессия семьи → /family", async () => {
    localStorage.setItem("sb-ref123-auth-token", '{"access_token":"x"}');
    const router = renderAt("/");
    await waitFor(() => expect(router.state.location.pathname).toBe("/family"));
  });

  it("и токен, и сессия → /app; кабинет открывается напрямую", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    localStorage.setItem("sb-ref123-auth-token", '{"access_token":"x"}');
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
});
