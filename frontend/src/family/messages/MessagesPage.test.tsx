import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { recipientFixture } from "@/test/recipient";

import type { FamilyMessage } from "./api";
import { MessagesPage } from "./MessagesPage";
import { addDays, untilEndOf, zonedMidnight } from "./showUntil";

const NOW = new Date("2026-12-02T06:00:00Z"); // 12:00 в Бишкеке
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sent = (method: string, path: string) =>
  fetchMock.mock.calls.map(([r]) => r as Request).filter((r) => r.method === method && new URL(r.url).pathname === path);
// В jsdom `request.formData()` с файлом зависает — поля смотрим при сборке формы.
const appendSpy = vi.spyOn(FormData.prototype, "append");
const appended = () => appendSpy.mock.calls.map(([name, value]) => [name, typeof value === "string" ? value : "<file>"]);

function message(id: string, over: Partial<FamilyMessage> = {}): FamilyMessage {
  return {
    id, kind: "day_note", text: `Текст ${id}`, voice_url: null, photo_url: null, author_name: "Нурлан Асанов",
    show_from: "2026-12-02T03:00:00Z", show_until: "2026-12-02T18:00:00Z", played_at: null, active: true,
    created_at: "2026-12-02T03:00:00Z", ...over,
  };
}

let list: FamilyMessage[] = [];

function serve() {
  fetchMock.mockImplementation(async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/recipients/r1") return json({ ...recipientFixture, id: "r1" });
    if (pathname === "/api/recipients/r1/messages" && request.method === "GET") return json(list);
    if (pathname === "/api/recipients/r1/messages" && request.method === "POST") {
      const created = message("new", { text: "Сегодня пенсию принесут" });
      list = [created, ...list];
      return json(created, 201);
    }
    if (request.method === "DELETE" && pathname.startsWith("/api/messages/")) {
      list = list.filter((m) => !pathname.endsWith(m.id));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage() {
  const router = createMemoryRouter([{ path: "/family/:rid/messages", element: <MessagesPage /> }], { initialEntries: ["/family/r1/messages"] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  fetchMock.mockReset();
  appendSpy.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  list = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("срок показа по поясу близкого", () => {
  it("местная полночь и «до конца дня» для разных поясов, включая переход на летнее время", () => {
    expect(zonedMidnight("2026-12-03", "Asia/Bishkek").toISOString()).toBe("2026-12-02T18:00:00.000Z");
    expect(untilEndOf("2026-12-02", "Europe/Moscow").toISOString()).toBe("2026-12-02T21:00:00.000Z");
    // В Берлине 29.03.2026 переход на летнее время: полночь 30.03 — уже UTC+2.
    expect(untilEndOf("2026-03-29", "Europe/Berlin").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(zonedMidnight("2026-03-29", "Europe/Berlin").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("страница сообщений (ТЗ 8.18.1)", () => {
  it("проверка текста и даты, отправка multipart «до даты»", async () => {
    serve();
    renderPage();
    const user = userEvent.setup();
    const send = await screen.findByRole("button", { name: "Отправить на экран" });
    await user.click(send);
    const text = screen.getByRole("textbox", { name: "Сообщение" });
    expect(screen.getByText("Напишите сообщение")).toBeInTheDocument();
    expect(text).toHaveFocus();
    expect(sent("POST", "/api/recipients/r1/messages")).toHaveLength(0);

    await user.type(text, "  Сегодня пенсию принесут  ");
    expect(screen.getByText("23 из 140")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "До даты" }));
    const date = screen.getByLabelText("Последний день показа");
    expect(date).toHaveValue("2026-12-03");
    expect(date).toHaveAttribute("min", "2026-12-02");
    expect(date).toHaveAttribute("max", "2026-12-31");
    await user.clear(date);
    await user.type(date, "2027-02-01");
    await user.click(send);
    expect(screen.getByText("Дата — с сегодняшнего дня и не дальше чем через месяц")).toBeInTheDocument();
    expect(date).toHaveFocus();
    await user.clear(date);
    await user.type(date, "2026-12-05");
    await user.click(send);

    expect(await screen.findByText("Сообщение на экране")).toHaveAttribute("role", "status");
    expect(appended()).toEqual([["kind", "day_note"], ["text", "Сегодня пенсию принесут"], ["show_until", "2026-12-05T18:00:00.000Z"]]);
    expect(sent("POST", "/api/recipients/r1/messages")[0]?.headers.get("Content-Type")).toMatch(/^multipart\/form-data/);
    expect(text).toHaveValue("");
    const sentList = screen.getByRole("region", { name: "Отправленные" });
    expect(await within(sentList).findByText("Сегодня пенсию принесут")).toBeInTheDocument();
  });

  it("«до конца дня» — срок ставит сервер", async () => {
    serve();
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Сообщение" }), "Айпери придёт в 15:00");
    await user.click(screen.getByRole("button", { name: "Отправить на экран" }));
    await screen.findByText("Сообщение на экране");
    expect(appended()).toEqual([["kind", "day_note"], ["text", "Айпери придёт в 15:00"]]);
  });

  it("список: на экране, срок, «прослушано в …», истёкшие; удаление", async () => {
    list = [
      message("a", { voice_url: "https://storage.test/a.m4a", played_at: "2026-12-02T12:20:00Z" }),
      message("b", { voice_url: "https://storage.test/b.m4a" }),
      message("old", { active: false, show_until: "2026-12-01T18:00:00Z" }),
      message("card", { kind: "postcard" }),
    ];
    serve();
    renderPage();
    const sentList = await screen.findByRole("region", { name: "Отправленные" });
    const cards = await within(sentList).findAllByRole("article");
    expect(cards).toHaveLength(3);
    expect(within(cards[0]!).getByText("На экране")).toBeInTheDocument();
    expect(within(cards[0]!).getByText("Показывается до конца дня 2 декабря")).toBeInTheDocument();
    expect(within(cards[0]!).getByText("Прослушано 2 декабря в 18:20")).toBeInTheDocument();
    expect(within(cards[1]!).getByText("Голос ещё не прослушан")).toBeInTheDocument();
    expect(within(cards[2]!).queryByText("На экране")).not.toBeInTheDocument();
    expect(within(cards[2]!).getByText("Срок показа закончился")).toBeInTheDocument();
    expect(within(cards[0]!).getByText(/^Нурлан Асанов · 2 декабря, 09:00$/)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(within(cards[1]!).getByRole("button", { name: "Удалить" }));
    await user.click(within(within(cards[1]!).getByRole("group")).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(within(sentList).getAllByRole("article")).toHaveLength(2));
    expect(sent("DELETE", "/api/messages/b")).toHaveLength(1);
  });
});
