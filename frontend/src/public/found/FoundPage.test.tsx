import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import type { Fix } from "@/features/safety/heartbeat";
import { i18n } from "@/i18n";

import { notifyBody } from "./foundApi";
import { FoundPage } from "./FoundPage";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const FOUND: Schemas["FoundOut"] = {
  shown_name: "Апа",
  grammatical_gender: "f",
  phones: [{ name: "Нурлан", relation: "son", phone: "+996 (555) 000-001" }],
  show_memory_line: false,
  address: null,
};
const FIX: Fix = { lat: 42.8746, lng: 74.5698, accuracy: 15, at: 0 };

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const calls = (method: string) => fetchMock.mock.calls.map(([r]) => r).filter((r) => r.method === method);

function serve({ page = Response.json(FOUND), notify = () => Response.json({ received: true }, { status: 201 }) }: {
  page?: Response;
  notify?: () => Response;
} = {}) {
  fetchMock.mockImplementation(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === `/api/public/found/${TOKEN}` && request.method === "GET") return page.clone();
    if (pathname === `/api/public/found/${TOKEN}/notify` && request.method === "POST") return notify();
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage(locate: () => Promise<Fix | null> = async () => FIX) {
  const router = createMemoryRouter([{ path: "/found/:token", element: <FoundPage locate={locate} /> }], {
    initialEntries: [`/found/${TOKEN}`],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("страница нашедшего (ТЗ 8.17.2, задача 5.5)", () => {
  it("имя по роду, звонок родным, 103, без адреса; одно открытие — один запрос; noindex", async () => {
    serve();
    renderPage();
    expect(await screen.findByRole("heading", { name: "Спасибо, что помогаете!" })).toBeInTheDocument();
    expect(screen.getByText("Апа может быть растеряна. Пожалуйста, побудьте рядом и говорите спокойно")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Позвонить: Нурлан \(Сын\)/ })).toHaveAttribute("href", "tel:+996555000001");
    expect(screen.getByRole("link", { name: "Позвонить 103" })).toHaveAttribute("href", "tel:103");
    expect(screen.queryByText("Адрес дома")).toBeNull();
    expect(screen.queryByText(/проблемы с памятью/)).toBeNull();
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
    expect(calls("GET")).toHaveLength(1);
    expect(calls("POST")).toHaveLength(0); // простое открытие не сообщает родным
  });

  it("адрес и строка о памяти — только если их включила семья; кыргызский язык", async () => {
    await i18n.changeLanguage("ky");
    serve({ page: Response.json({ ...FOUND, address: "Бишкек, Токтогул көч., 1", show_memory_line: true }) });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Рахмат, жардам бергениңиз үчүн!" })).toBeInTheDocument();
    expect(screen.getByText("Бишкек, Токтогул көч., 1")).toBeInTheDocument();
    expect(screen.getByText(/Эс-тутумунда көйгөй/)).toBeInTheDocument();
  });

  it("«Сообщить родным»: точка нашедшего, необязательные поля, одно сообщение на двойное нажатие", async () => {
    serve();
    const locate = vi.fn(async () => FIX);
    renderPage(locate);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Ваш телефон (необязательно)"), " +996 700 123 456 ");
    await user.type(screen.getByLabelText("Сообщение родным (необязательно)"), "Мы у ЦУМа");
    const button = screen.getByRole("button", { name: "Сообщить родным, где мы сейчас" });
    await user.dblClick(button);
    expect(await screen.findByRole("status")).toHaveTextContent("Родные получили сообщение и координаты");
    expect(locate).toHaveBeenCalledTimes(1);
    const posts = calls("POST");
    expect(posts).toHaveLength(1);
    expect(await posts[0]!.json()).toEqual({
      lat: 42.8746, lng: 74.5698, accuracy: 15, finder_phone: "+996 700 123 456", message: "Мы у ЦУМа",
    });
  });

  it("без геолокации сообщение тоже уходит — без координат и без пустых полей", async () => {
    serve();
    renderPage(async () => null);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Сообщить родным, где мы сейчас" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Место определить не удалось");
    expect(await calls("POST")[0]!.json()).toEqual({});
    expect(notifyBody({ ...FIX, accuracy: null }, " ", "")).toEqual({ lat: 42.8746, lng: 74.5698 });
  });

  it("лимит и неверный номер: понятная ошибка, кнопку можно нажать снова", async () => {
    const responses = [
      Response.json({ code: "RATE_LIMITED" }, { status: 429 }),
      Response.json({ code: "VALIDATION_ERROR" }, { status: 422 }),
    ];
    serve({ notify: () => responses.shift() ?? Response.json({ received: true }, { status: 201 }) });
    renderPage();
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Сообщить родным, где мы сейчас" });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("уже отправили много сообщений");
    await user.click(button);
    expect(await screen.findByText(/Проверьте номер/)).toBeInTheDocument();
    await user.click(button);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Родные получили сообщение"));
  });

  it("отозванная карточка — «Карточка недействительна» и звонок 103", async () => {
    serve({ page: Response.json({ code: "NOT_FOUND" }, { status: 404 }) });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Карточка недействительна" })).toBeInTheDocument();
    expect(screen.getByText("Если нужна помощь — звоните 103")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Сообщить родным/ })).toBeNull();
  });

  it("сбой сети — повтор загрузки", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    renderPage();
    const retry = await screen.findByRole("button", { name: "Повторить" });
    serve();
    await userEvent.setup().click(retry);
    expect(await screen.findByRole("heading", { name: "Спасибо, что помогаете!" })).toBeInTheDocument();
  });
});
