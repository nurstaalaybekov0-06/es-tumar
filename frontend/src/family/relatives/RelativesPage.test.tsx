import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import type { Relative } from "./api";
import { RelativesPage } from "./RelativesPage";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sent = (method: string, path: string) =>
  fetchMock.mock.calls.map(([r]) => r as Request).filter((r) => r.method === method && new URL(r.url).pathname === path);

function relative(id: string, over: Partial<Relative> = {}): Relative {
  return {
    id, recipient_id: "r1", name: "Айпери", relation: "granddaughter", phone: "+996 555 000 002", is_emergency: false,
    note: null, sort_order: 0, photo_urls: [], avatar_url: null, voice_url: null,
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over,
  };
}

let db: Relative[] = [];

function serve() {
  fetchMock.mockImplementation(async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/recipients/r1/relatives" && request.method === "GET") return json(db);
    if (pathname === "/api/recipients/r1/relatives" && request.method === "POST") {
      const body = (await request.clone().json()) as Partial<Relative>;
      const created = relative("new", body);
      db = [...db, created];
      return json(created, 201);
    }
    const match = /^\/api\/relatives\/(.+)$/.exec(pathname);
    if (match && request.method === "PATCH") {
      const body = (await request.clone().json()) as Partial<Relative>;
      db = db.map((r) => (r.id === match[1] ? { ...r, ...body } : r));
      return json(db.find((r) => r.id === match[1]));
    }
    if (match && request.method === "DELETE") {
      db = db.filter((r) => r.id !== match[1]);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage() {
  const router = createMemoryRouter([{ path: "/family/:rid/relatives", element: <RelativesPage /> }], { initialEntries: ["/family/r1/relatives"] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  db = [];
});
afterEach(() => vi.unstubAllGlobals());

describe("родные в кабинете (ТЗ 8.10.1, задача 5.0)", () => {
  it("список: кем приходится, телефон-ссылка, предупреждение без экстренного контакта", async () => {
    db = [relative("a", { note: "Бул сиздин небереңиз" })];
    serve();
    renderPage();
    const card = await screen.findByRole("article", { name: "Айпери" });
    expect(within(card).getByText("Внучка")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "+996 555 000 002" })).toHaveAttribute("href", "tel:+996555000002");
    expect(within(card).getByText("Бул сиздин небереңиз")).toBeInTheDocument();
    expect(screen.getByText(/Нет экстренного контакта/)).toBeInTheDocument();
  });

  it("добавление: проверки с фокусом, согласие обязательно, экстренному нужен телефон", async () => {
    db = [relative("a", { sort_order: 4 })];
    serve();
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "+ Добавить родного" }));
    expect(screen.getByRole("heading", { name: "Новый родной" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Напишите имя")).toBeInTheDocument();
    expect(screen.getByText("Выберите, кем приходится")).toBeInTheDocument();
    expect(screen.getByText("Нужно согласие этого человека")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Имя" })).toHaveFocus();

    await user.type(screen.getByRole("textbox", { name: "Имя" }), " Нурлан ");
    await user.selectOptions(screen.getByRole("combobox", { name: "Кем приходится" }), "son");
    await user.click(screen.getByRole("checkbox", { name: /Экстренный контакт/ }));
    await user.click(screen.getByRole("checkbox", { name: /согласен/ }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Для экстренного контакта нужен телефон")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Телефон" })).toHaveFocus();
    await user.type(screen.getByRole("textbox", { name: "Телефон" }), "+996 555 000 001");
    await user.type(screen.getByRole("textbox", { name: "Что сказать" }), "Бул сиздин уулуңуз");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Сохранено")).toHaveAttribute("role", "status");
    expect(await sent("POST", "/api/recipients/r1/relatives")[0]?.json()).toEqual({
      name: "Нурлан", relation: "son", phone: "+996 555 000 001", is_emergency: true, note: "Бул сиздин уулуңуз",
      sort_order: 5, consent_confirmed: true,
    });
    expect(await screen.findByRole("article", { name: "Нурлан" })).toBeInTheDocument();
    expect(screen.queryByText(/Нет экстренного контакта/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Добавить родного" })).toHaveFocus();
  });

  it("изменение без повторного согласия и удаление с подтверждением", async () => {
    db = [relative("a", { is_emergency: true })];
    serve();
    renderPage();
    const user = userEvent.setup();
    const card = await screen.findByRole("article", { name: "Айпери" });
    await user.click(within(card).getByRole("button", { name: "Изменить" }));
    expect(screen.queryByRole("checkbox", { name: /согласен/ })).not.toBeInTheDocument();
    const phone = screen.getByRole("textbox", { name: "Телефон" });
    await user.clear(phone);
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Для экстренного контакта нужен телефон")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /Экстренный контакт/ }));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Сохранено");
    expect(await sent("PATCH", "/api/relatives/a")[0]?.json()).toEqual({
      name: "Айпери", relation: "granddaughter", phone: null, is_emergency: false, note: null,
    });

    const updated = await screen.findByRole("article", { name: "Айпери" });
    expect(within(updated).getByText("Телефон не указан")).toBeInTheDocument();
    await user.click(within(updated).getByRole("button", { name: "Удалить" }));
    await user.click(within(within(updated).getByRole("group")).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(screen.queryByRole("article")).not.toBeInTheDocument());
    expect(sent("DELETE", "/api/relatives/a")).toHaveLength(1);
    expect(screen.getByText("Удалено")).toBeInTheDocument();
  });
});
