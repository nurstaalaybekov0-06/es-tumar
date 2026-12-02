import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import { AccountPage } from "./AccountPage";
import { AuthContext, type AuthState } from "./auth/authContext";

const auth: AuthState = {
  configured: true,
  loading: false,
  session: null,
  recovering: false,
  finishRecovery: () => {},
  signOut: async () => {},
};

function me(linked: boolean) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    full_name: "Айгуль",
    phone: null,
    locale: "ru",
    email: "family@example.com",
    telegram_linked: linked,
  };
}

function renderAccount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AuthContext.Provider value={auth}>
        <AccountPage />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("выдаёт ссылку на бота, ждёт привязки и показывает «подключён»", async () => {
  let reads = 0;
  let linkedAfter = Infinity;
  const fetcher = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/telegram/link-token" && request.method === "POST") {
      // Первый опрос после выдачи ссылки — ещё не привязан, второй — уже привязан.
      linkedAfter = reads + 1;
      return Response.json(
        { deep_link: "https://t.me/EsKgBot?start=abc", expires_at: new Date(Date.now() + 15 * 60_000).toISOString() },
        { status: 201 },
      );
    }
    reads++;
    return Response.json(me(reads > linkedAfter));
  });
  vi.stubGlobal("fetch", fetcher);
  renderAccount();
  await advance(25);
  fireEvent.click(screen.getByRole("button", { name: "Подключить Telegram" }));
  await advance(25);
  const open = screen.getByRole("link", { name: "Открыть Telegram" });
  expect(open).toHaveAttribute("href", "https://t.me/EsKgBot?start=abc");
  expect(open).toHaveAttribute("target", "_blank");
  expect(open).toHaveAttribute("rel", "noopener noreferrer");
  expect(open).toHaveAccessibleDescription(/в новой вкладке или в приложении/);
  expect(open).toHaveFocus();
  expect(screen.getByText("Ждём подтверждения в Telegram…")).toBeInTheDocument();
  await advance(3_000);
  expect(screen.queryByText("Telegram подключён — уведомления приходят туда")).toBeNull();
  await advance(3_000);
  expect(screen.getByText("Telegram подключён — уведомления приходят туда")).toBeInTheDocument();
  const readsWhenLinked = reads;
  await advance(30_000);
  expect(reads).toBe(readsWhenLinked);
});

it("после 15 минут перестаёт ждать и даёт новую ссылку", async () => {
  let reads = 0;
  let links = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      if (request.method === "POST") {
        links++;
        return Response.json(
          { deep_link: `https://t.me/EsKgBot?start=t${links}`, expires_at: new Date(Date.now() + 10_000).toISOString() },
          { status: 201 },
        );
      }
      reads++;
      return Response.json(me(false));
    }),
  );
  renderAccount();
  await advance(25);
  fireEvent.click(screen.getByRole("button", { name: "Подключить Telegram" }));
  await advance(10_000);
  expect(screen.getByText("Срок действия ссылки истёк.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Открыть Telegram" })).toBeNull();
  const readsAtExpiry = reads;
  await advance(30_000);
  expect(reads).toBe(readsAtExpiry);
  fireEvent.click(screen.getByRole("button", { name: "Новая ссылка" }));
  await advance(25);
  expect(links).toBe(2);
  expect(screen.getByRole("link", { name: "Открыть Telegram" })).toHaveAttribute("href", "https://t.me/EsKgBot?start=t2");
});

it("сообщает, что бот не настроен", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) =>
      request.method === "POST"
        ? Response.json({ code: "TELEGRAM_UNAVAILABLE", message: "Telegram bot is not configured" }, { status: 503 })
        : Response.json(me(false)),
    ),
  );
  renderAccount();
  await advance(25);
  fireEvent.click(screen.getByRole("button", { name: "Подключить Telegram" }));
  await advance(25);
  expect(screen.getByText("Бот пока не настроен на сервере. Попробуйте позже")).toBeInTheDocument();
});

it("сохраняет ссылку при временной ошибке опроса и восстанавливается", async () => {
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    if (request.method === "POST") {
      return Response.json({
        deep_link: "https://t.me/EsKgBot?start=abc",
        expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      }, { status: 201 });
    }
    reads++;
    if (reads === 2) return Response.json({ code: "ERROR", detail: "offline" }, { status: 503 });
    return Response.json(me(reads >= 3));
  }));
  renderAccount();
  await advance(25);
  fireEvent.click(screen.getByRole("button", { name: "Подключить Telegram" }));
  await advance(3_025);
  expect(screen.getByText("Не удалось проверить подключение. Пробуем ещё раз…")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Открыть Telegram" })).toBeInTheDocument();
  await advance(3_000);
  expect(screen.getByText("Telegram подключён — уведомления приходят туда")).toBeInTheDocument();
});

it("отключает Telegram", async () => {
  let attempts = 0;
  let linked = true;
  const fetcher = vi.fn(async (request: Request) => {
    if (request.method === "DELETE") {
      attempts++;
      if (attempts === 1) return Response.json({ code: "ERROR", detail: "failed" }, { status: 503 });
      linked = false;
      return new Response(null, { status: 204 });
    }
    return Response.json(me(linked));
  });
  vi.stubGlobal("fetch", fetcher);
  renderAccount();
  await advance(25);
  expect(screen.getByText(/\/status — как дела/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Отключить Telegram" }));
  await advance(25);
  expect(screen.getByRole("alert")).toHaveTextContent("Не удалось отключить. Попробуйте ещё раз");
  fireEvent.click(screen.getByRole("button", { name: "Отключить Telegram" }));
  await advance(25);
  expect(fetcher.mock.calls.some(([request]) => request.method === "DELETE" && new URL(request.url).pathname === "/api/telegram/link")).toBe(true);
  expect(screen.getByRole("button", { name: "Подключить Telegram" })).toBeInTheDocument();
});
