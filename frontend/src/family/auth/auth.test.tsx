import type { AuthChangeEvent, Session, SupabaseClient } from "@supabase/supabase-js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/api/client";
import { routes } from "@/app/routes";
import { i18n } from "@/i18n";
import { setSupabaseForTests } from "@/lib/supabase";

const SESSION = { access_token: "jwt", refresh_token: "r", expires_at: 9_999_999_999, user: { id: "u1" } } as unknown as Session;
const PROFILE: Schemas["MeOut"] = {
  id: "u1", full_name: "Айгуль", email: "aigul@example.kg", phone: "+996 555 123 456",
  locale: "ru", telegram_linked: false,
};
const RECIPIENT: Schemas["RecipientListItem"] = {
  id: "r1", full_name: "Каныкей Осмонова", display_name: "Апа", support_level: "supported",
  index_value: 84, unread_alerts: 2, last_seen_at: null, role: "member", signal_level: "watch",
};

type Listener = (event: AuthChangeEvent, session: Session | null) => void;

function fakeSupabase(initial: Session | null, signInError: { code: string; status: number } | null = null) {
  let session = initial;
  let listener: Listener | null = null;
  function emit(event: AuthChangeEvent, next: Session | null) {
    session = next;
    listener?.(event, session);
  }
  const auth = {
    initialize: vi.fn(async (): Promise<{ error: { code: string } | null }> => ({ error: null })),
    getSession: vi.fn(async () => ({ data: { session } })),
    onAuthStateChange: vi.fn((cb: Listener) => {
      listener = cb;
      cb("INITIAL_SESSION", session);
      return { data: { subscription: { unsubscribe: () => { listener = null; } } } };
    }),
    signInWithPassword: vi.fn(async () => {
      if (signInError) return { data: { session: null }, error: signInError };
      emit("SIGNED_IN", SESSION);
      return { data: { session }, error: null };
    }),
    signUp: vi.fn(async (): Promise<{ data: { session: Session | null }; error: null }> => ({
      data: { session: null }, error: null,
    })),
    resetPasswordForEmail: vi.fn(async () => ({ error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {
      emit("SIGNED_OUT", null);
      return { error: null };
    }),
  };
  setSupabaseForTests({ auth } as unknown as SupabaseClient);
  return { auth, emit };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return Object.assign(router, { queryClient });
}

const where = (router: ReturnType<typeof createMemoryRouter>) => router.state.location.pathname + router.state.location.search;

const fetchMock = vi.fn(async (request: Request) => {
  switch (new URL(request.url).pathname) {
    case "/api/me": return Response.json(PROFILE);
    case "/api/recipients": return Response.json([RECIPIENT]);
    default: return Response.json({}, { status: 404 });
  }
});

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  await i18n.changeLanguage("ru");
});

afterEach(() => {
  setSupabaseForTests(undefined);
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("вход семьи и возврат после входа (ТЗ 6.1, задача 2.5)", () => {
  it("без сессии кабинет отправляет на вход с возвратом", async () => {
    fakeSupabase(null);
    const router = renderAt("/family/account");
    await screen.findByRole("heading", { name: "Вход в кабинет семьи" });
    expect(where(router)).toBe("/auth/login?next=%2Ffamily%2Faccount");
  });

  it("после входа возвращает туда, откуда пришли (приглашение)", async () => {
    const supabase = fakeSupabase(null);
    const router = renderAt("/auth/login?next=%2Finvite%2Ftok123");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), " aigul@example.kg ");
    await user.type(screen.getByLabelText("Пароль"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    await screen.findByRole("heading", { name: "Приглашение в круг заботы" });
    expect(where(router)).toBe("/invite/tok123");
    expect(supabase.auth.signInWithPassword).toHaveBeenCalledWith({ email: "aigul@example.kg", password: "secret-pass" });
  });

  it("чужой адрес в next не используется — после входа /family", async () => {
    fakeSupabase(null);
    const router = renderAt("/auth/login?next=https%3A%2F%2Fevil.example");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), "a@b.kg");
    await user.type(screen.getByLabelText("Пароль"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Войти" }));
    await waitFor(() => expect(where(router)).toBe("/family"));
  });

  it("неверный пароль — понятное сообщение, без перехода", async () => {
    fakeSupabase(null, { code: "invalid_credentials", status: 400 });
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
    const router = renderAt("/family/account");
    await screen.findByLabelText("Ваше имя");
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 401 }));
    await act(async () => { await api.GET("/api/me"); });
    await waitFor(() => expect(where(router)).toBe("/auth/login?next=%2Ffamily%2Faccount"));
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});

describe("регистрация", () => {
  it.each([true, false])("возврат в приглашение, если подтверждение почты %s", async (confirmation) => {
    const { auth, emit } = fakeSupabase(null);
    if (!confirmation) auth.signUp.mockImplementationOnce(async () => {
      emit("SIGNED_IN", SESSION);
      return { data: { session: SESSION }, error: null };
    });
    const router = renderAt("/auth/register?next=%2Finvite%2Ftok123");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Ваше имя"), " Айгуль ");
    await user.type(screen.getByLabelText("Телефон"), "+996 555 123 456");
    await user.type(screen.getByLabelText("Электронная почта"), "aigul@example.kg");
    await user.type(screen.getByLabelText("Пароль"), "secret-password");
    await user.click(screen.getByRole("button", { name: "Создать аккаунт" }));
    expect(auth.signUp).toHaveBeenCalledWith({
      email: "aigul@example.kg", password: "secret-password",
      options: {
        data: { full_name: "Айгуль", phone: "+996 555 123 456" },
        emailRedirectTo: window.location.origin + "/auth/login?next=%2Finvite%2Ftok123",
      },
    });
    if (confirmation) {
      expect(await screen.findByRole("heading", { name: "Проверьте почту" })).toBeVisible();
      expect(screen.getByRole("link", { name: "Вернуться ко входу" })).toHaveAttribute("href", "/auth/login?next=%2Finvite%2Ftok123");
      expect(fetchMock).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(where(router)).toBe("/invite/tok123"));
      await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => new URL(request.url).pathname === "/api/me")).toBe(true));
    }
  });
});

describe("восстановление пароля", () => {
  it("просит письмо с возвратом и сохраняет приглашение", async () => {
    const { auth } = fakeSupabase(null);
    renderAt("/auth/reset?next=%2Finvite%2Ftok123");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Электронная почта"), "aigul@example.kg");
    await user.click(screen.getByRole("button", { name: "Отправить ссылку" }));
    expect(await screen.findByText(/Если такой адрес зарегистрирован/)).toBeVisible();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("aigul@example.kg", {
      redirectTo: window.location.origin + "/auth/reset?mode=update&next=%2Finvite%2Ftok123",
    });
  });

  it("сохраняет новый пароль после подтверждённого SDK восстановления", async () => {
    const { auth } = fakeSupabase(SESSION);
    const router = renderAt("/auth/reset?mode=update&next=%2Finvite%2Ftok123#type=recovery&access_token=jwt");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Новый пароль"), "new-password");
    await user.click(screen.getByRole("button", { name: "Сохранить пароль" }));
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "new-password" });
    await waitFor(() => expect(where(router)).toBe("/invite/tok123"));
  });

  it.each([null, SESSION])("истёкшая ссылка показывает ошибку и даёт запросить новую (%j)", async (session) => {
    const { auth } = fakeSupabase(session);
    auth.initialize.mockResolvedValueOnce({ error: { code: "otp_expired" } });
    renderAt("/auth/reset?mode=update&next=%2Finvite%2Ftok123#error_code=otp_expired");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ссылка устарела");
    expect(screen.getByRole("link", { name: "Запросить новую ссылку" })).toHaveAttribute("href", "/auth/reset?next=%2Finvite%2Ftok123");
    expect(screen.queryByLabelText("Новый пароль")).not.toBeInTheDocument();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("сохранившаяся сессия сама по себе не открывает форму нового пароля", async () => {
    fakeSupabase(SESSION);
    renderAt("/auth/reset?mode=update");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ссылка устарела");
  });
});

describe("приглашение", () => {
  const acceptRequests = () => fetchMock.mock.calls.filter(([request]) => request.method === "POST");

  it("отправляет запрос вступления только после нажатия и открывает страницу близкого", async () => {
    fakeSupabase(SESSION);
    fetchMock.mockImplementation(async (request) => {
      if (request.method === "POST") return Response.json({ recipient_id: "r1", display_name: "Апа", role: "member" });
      return Response.json(PROFILE);
    });
    const router = renderAt("/invite/tok123");
    const button = await screen.findByRole("button", { name: "Присоединиться" });
    expect(acceptRequests()).toHaveLength(0);
    await userEvent.setup().click(button);
    await waitFor(() => expect(where(router)).toBe("/family/r1"));
    expect(acceptRequests().map(([request]) => new URL(request.url).pathname)).toEqual(["/api/invites/tok123/accept"]);
    expect(acceptRequests()[0]?.[0].headers.get("Authorization")).toBe("Bearer jwt");
  });

  it("поясняет, что приглашение недействительно", async () => {
    fakeSupabase(SESSION);
    fetchMock.mockImplementation(async (request) => request.method === "POST"
      ? Response.json({ code: "INVITE_INVALID" }, { status: 400 })
      : Response.json(PROFILE));
    renderAt("/invite/tok123");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Присоединиться" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Приглашение недействительно");
    expect(screen.getByRole("link", { name: "Перейти в кабинет" })).toHaveAttribute("href", "/family");
  });
});

describe("кабинет семьи", () => {
  it("показывает карточку со статусом и ссылку добавления", async () => {
    fakeSupabase(SESSION);
    renderAt("/family");
    const card = await screen.findByRole("link", { name: /Апа.*Каныкей Осмонова/ });
    expect(card).toHaveAttribute("href", "/family/r1");
    expect(card).toHaveTextContent("2 новые тревоги");
    expect(card).toHaveTextContent("84");
    expect(screen.getByRole("link", { name: "Добавить близкого" })).toHaveAttribute("href", "/family/new");
  });

  it("показывает загрузку, ошибку, повтор и пустое состояние списка", async () => {
    fakeSupabase(SESSION);
    const response = deferred<Response>();
    let calls = 0;
    fetchMock.mockImplementation(async (request) => {
      if (new URL(request.url).pathname === "/api/me") return Response.json(PROFILE);
      return ++calls === 1 ? response.promise : Response.json([]);
    });
    renderAt("/family");
    await screen.findByRole("heading", { name: "Ваши близкие" });
    expect(screen.getByRole("status")).toHaveTextContent("Загрузка");
    response.resolve(Response.json({}, { status: 503 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить список");
    await userEvent.setup().click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByText(/Здесь появятся близкие/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Добавить близкого" })).toHaveAttribute("href", "/family/new");
  });

  it("использует русский без явного выбора и сохраняет выбор кыргызского", async () => {
    fakeSupabase(SESSION);
    await i18n.changeLanguage("ky");
    renderAt("/family");
    expect(await screen.findByRole("heading", { name: "Ваши близкие" })).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: "Кыргызча" }));
    expect(await screen.findByRole("heading", { name: "Сиздин жакындарыңыз" })).toBeVisible();
    expect(document.documentElement.lang).toBe("ky");
    expect(localStorage.getItem("es.lang")).toBe("ky");
  });

  it("профиль показывает валидацию и сохраняет имя, телефон и язык", async () => {
    fakeSupabase(SESSION);
    fetchMock.mockImplementation(async (request) => request.method === "PATCH"
      ? Response.json({ ...PROFILE, ...(await request.clone().json()) })
      : Response.json(PROFILE));
    renderAt("/family/account");
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Ваше имя");
    await user.clear(name);
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(name).toHaveAccessibleDescription("Заполните это поле");
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, " Айсулуу ");
    await user.clear(screen.getByLabelText("Телефон"));
    const languages = screen.getByRole("group", { name: "Язык кабинета" });
    await user.click(within(languages).getByRole("button", { name: "Кыргызча" }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Сакталды");
    const request = fetchMock.mock.calls.find(([request]) => request.method === "PATCH")?.[0];
    expect(await request?.json()).toEqual({ full_name: "Айсулуу", phone: null, locale: "ky" });
    expect(document.documentElement.lang).toBe("ky");
  });

  it("очищает данные при выходе и не возвращает в кеш незавершённое сохранение", async () => {
    const { auth } = fakeSupabase(SESSION);
    const patch = deferred<Response>();
    fetchMock.mockImplementation(async (request) => request.method === "PATCH" ? patch.promise : Response.json(PROFILE));
    const router = renderAt("/family/account");
    const user = userEvent.setup();
    await screen.findByLabelText("Ваше имя");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => request.method === "PATCH")).toBe(true));
    const request = fetchMock.mock.calls.find(([request]) => request.method === "PATCH")?.[0];
    await user.click(screen.getByRole("button", { name: "Выйти" }));
    await waitFor(() => expect(where(router)).toBe("/"));
    expect(request?.signal.aborted).toBe(true);
    await act(async () => patch.resolve(Response.json({ ...PROFILE, locale: "ky" })));
    expect(router.queryClient.getQueryData(["me"])).toBeUndefined();
    expect(router.queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(i18n.language).toBe("ru");
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });
});

describe("смена сессии", () => {
  it("несколько параллельных 401 запускают однократный выход и сохраняют полный маршрут", async () => {
    const { auth } = fakeSupabase(SESSION);
    const router = renderAt("/family/account?tab=profile#details");
    await screen.findByLabelText("Ваше имя");
    const pending = deferred<Response>();
    fetchMock.mockImplementation(async () => (await pending.promise).clone());
    const signOut = deferred<{ error: null }>();
    auth.signOut.mockReturnValueOnce(signOut.promise);
    fetchMock.mockClear();
    const requests = Promise.allSettled([api.GET("/api/me"), api.GET("/api/recipients")]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {
      pending.resolve(Response.json({}, { status: 401 }));
      await requests;
    });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(router.queryClient.getQueryData(["me"])).toBeUndefined();
    await act(async () => signOut.resolve({ error: null }));
    await waitFor(() => expect(where(router)).toBe("/auth/login?next=%2Ffamily%2Faccount%3Ftab%3Dprofile%23details"));
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("401 от старого JWT не завершает обновлённую сессию", async () => {
    const { auth, emit } = fakeSupabase(SESSION);
    const router = renderAt("/family/account");
    await screen.findByLabelText("Ваше имя");
    const first = deferred<Response>();
    fetchMock.mockClear();
    fetchMock.mockReturnValueOnce(first.promise);
    const request = api.GET("/api/me");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    act(() => emit("TOKEN_REFRESHED", { ...SESSION, access_token: "new-jwt" }));
    await act(async () => {
      first.resolve(Response.json({}, { status: 401 }));
      await request;
    });
    await api.GET("/api/me");
    expect(fetchMock.mock.calls.map(([r]) => r.headers.get("Authorization"))).toEqual(["Bearer jwt", "Bearer new-jwt"]);
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(where(router)).toBe("/family/account");
  });

  it("внешний выход Supabase снимает доступ и очищает данные", async () => {
    const { emit } = fakeSupabase(SESSION);
    const router = renderAt("/family");
    await screen.findByText("Каныкей Осмонова");
    act(() => emit("SIGNED_OUT", null));
    await waitFor(() => expect(where(router)).toBe("/auth/login?next=%2Ffamily"));
    expect(router.queryClient.getQueryData(["recipients"])).toBeUndefined();
  });
});
