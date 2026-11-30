import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { familyAuthMiddleware } from "@/api/client";
import { i18n } from "@/i18n";
import { setSupabaseForTests } from "@/lib/supabase";

import { FamilyRoot } from "../FamilyRoot";
import { LoginPage } from "./LoginPage";
import { RequireFamilyAuth } from "./RequireFamilyAuth";

const SESSION = { access_token: "jwt", refresh_token: "r", expires_at: 9_999_999_999, user: { id: "u1" } } as unknown as Session;

type Listener = (event: string, session: Session | null) => void;

function fakeSupabase(initial: Session | null, signInError: { code: string; status: number } | null = null) {
  let session = initial;
  let listener: Listener | null = null;
  const auth = {
    getSession: vi.fn(async () => ({ data: { session } })),
    onAuthStateChange: vi.fn((cb: Listener) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    signInWithPassword: vi.fn(async () => {
      if (signInError) return { data: { session: null }, error: signInError };
      session = SESSION;
      listener?.("SIGNED_IN", session);
      return { data: { session }, error: null };
    }),
    signOut: vi.fn(async () => {
      session = null;
      listener?.("SIGNED_OUT", null);
      return { error: null };
    }),
  };
  return { auth } as unknown as SupabaseClient & { auth: typeof auth };
}

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}

function renderAt(path: string) {
  const guarded = <RequireFamilyAuth><Where /></RequireFamilyAuth>;
  const router = createMemoryRouter(
    [
      {
        element: <FamilyRoot />,
        children: [
          { path: "/auth/login", element: <LoginPage /> },
          { path: "/invite/:token", element: guarded },
          { path: "/family", element: guarded },
          { path: "/family/account", element: guarded },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const where = (router: ReturnType<typeof createMemoryRouter>) => router.state.location.pathname + router.state.location.search;

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});

afterEach(() => setSupabaseForTests(undefined));

describe("вход семьи и возврат после входа (ТЗ 6.1, задача 2.5)", () => {
  it("без сессии кабинет отправляет на вход с возвратом", async () => {
    setSupabaseForTests(fakeSupabase(null));
    const router = renderAt("/family/account");
    await screen.findByRole("heading", { name: "Вход в кабинет семьи" });
    expect(where(router)).toBe("/auth/login?next=%2Ffamily%2Faccount");
  });

  it("после входа возвращает туда, откуда пришли (приглашение)", async () => {
    const supabase = fakeSupabase(null);
    setSupabaseForTests(supabase);
    const router = renderAt("/auth/login?next=%2Finvite%2Ftok123");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), " aigul@example.kg ");
    await user.type(screen.getByLabelText("Пароль"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    expect(await screen.findByTestId("where")).toHaveTextContent("/invite/tok123");
    expect(where(router)).toBe("/invite/tok123");
    expect(supabase.auth.signInWithPassword).toHaveBeenCalledWith({ email: "aigul@example.kg", password: "secret-pass" });
  });

  it("чужой адрес в next не используется — после входа /family", async () => {
    setSupabaseForTests(fakeSupabase(null));
    const router = renderAt("/auth/login?next=https%3A%2F%2Fevil.example");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), "a@b.kg");
    await user.type(screen.getByLabelText("Пароль"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    await waitFor(() => expect(where(router)).toBe("/family"));
  });

  it("неверный пароль — понятное сообщение, без перехода", async () => {
    setSupabaseForTests(fakeSupabase(null, { code: "invalid_credentials", status: 400 }));
    const router = renderAt("/auth/login");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), "a@b.kg");
    await user.type(screen.getByLabelText("Пароль"), "wrong");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Неверная почта или пароль");
    expect(where(router)).toBe("/auth/login");
  });

  it("пустые поля — подсказки у полей, запрос не уходит", async () => {
    const supabase = fakeSupabase(null);
    setSupabaseForTests(supabase);
    renderAt("/auth/login");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Войти" }));
    expect(screen.getAllByText("Заполните это поле")).toHaveLength(2);
    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("Supabase не настроен — объяснение вместо формы", async () => {
    setSupabaseForTests(null);
    renderAt("/auth/login");
    expect(await screen.findByRole("alert")).toHaveTextContent("Вход на этом сервере пока не настроен");
    expect(screen.queryByLabelText("Пароль")).not.toBeInTheDocument();
  });

  it("401 от API: выход и вход с возвратом на текущую страницу", async () => {
    const supabase = fakeSupabase(SESSION);
    setSupabaseForTests(supabase);
    const router = renderAt("/family/account");
    expect(await screen.findByTestId("where")).toHaveTextContent("/family/account");
    await act(async () => {
      await familyAuthMiddleware.onResponse?.({
        request: new Request("https://api.example/api/me"),
        response: new Response("{}", { status: 401 }),
      } as never);
    });
    await waitFor(() => expect(where(router)).toBe("/auth/login?next=%2Ffamily%2Faccount"));
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});
