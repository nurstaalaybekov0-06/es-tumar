import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import type { Relative } from "@/family/relatives/api";
import { i18n } from "@/i18n";
import { recipientFixture } from "@/test/recipient";

import type { IdCard, IdCardState } from "./api";
import { CardPage } from "./CardPage";
import { initialPhones } from "./cardForm";

const RID = recipientFixture.id;
const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const sent = (method: string, path: string) =>
  fetchMock.mock.calls.map(([r]) => r).filter((r) => r.method === method && new URL(r.url).pathname === path);

function relative(id: string, name: string, over: Partial<Relative> = {}): Relative {
  return {
    id, recipient_id: RID, name, relation: "son", phone: `+996 555 000 00${id.length}`, is_emergency: false,
    note: null, sort_order: 0, photo_urls: [], avatar_url: null, voice_url: null,
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...over,
  };
}

const NURLAN = relative("n", "Нурлан", { phone: "+996 555 000 001" });
const AIPERI = relative("ai", "Айпери", { phone: "+996 555 000 002", is_emergency: true });
const BAKYT = relative("bak", "Бакыт", { phone: "+996 555 000 003" });
const NO_PHONE = relative("np", "Соседка", { phone: null });

function card(id: string, over: Partial<IdCard> = {}): IdCard {
  return {
    id, found_url: `https://es.example/found/token-${id}`, shown_name: "Апа", phone_relative_ids: [AIPERI.id],
    show_memory_line: false, show_address: false, created_at: "2026-12-01T00:00:00Z", last_scanned_at: null, ...over,
  };
}

let state: IdCardState;
let relatives: Relative[];
let recipient: Schemas["RecipientOut"];

function serve() {
  fetchMock.mockImplementation(async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === `/api/recipients/${RID}` && request.method === "GET") return Response.json(recipient);
    if (pathname === `/api/recipients/${RID}/relatives`) return Response.json(relatives);
    if (pathname === `/api/recipients/${RID}/id-card` && request.method === "GET") return Response.json(state);
    if (pathname === `/api/recipients/${RID}/id-card` && request.method === "POST") {
      const body = (await request.clone().json()) as Schemas["IdCardIn"];
      const created = card(`c${fetchMock.mock.calls.length}`, body);
      state = { ...state, card: created };
      return Response.json(created, { status: 201 });
    }
    if (pathname === `/api/recipients/${RID}/id-card.pdf`) {
      return new Response(new Blob([`%PDF ${searchParams.get("lang")}`]), { headers: { "Content-Type": "application/pdf" } });
    }
    if (pathname.startsWith("/api/id-cards/") && request.method === "DELETE") {
      state = { ...state, card: null };
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage() {
  const router = createMemoryRouter([
    { path: "/family/:rid/card", element: <CardPage /> },
    { path: "/family/:rid/relatives", element: <h1>Родные</h1> },
  ], { initialEntries: [`/family/${RID}/card`] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  state = { card: null, scans: [] };
  relatives = [NURLAN, AIPERI, BAKYT, NO_PHONE];
  recipient = { ...recipientFixture, display_name: "Апа" };
  serve();
});
afterEach(() => vi.unstubAllGlobals());

describe("телефоны на карточке (ТЗ 8.17.1)", () => {
  it("по умолчанию — экстренные; у действующей карточки — её выбор; без номера не предлагаются", () => {
    expect(initialPhones(null, [NURLAN, AIPERI, NO_PHONE])).toEqual([AIPERI.id]);
    expect(initialPhones(null, [NURLAN, BAKYT, NO_PHONE])).toEqual([NURLAN.id, BAKYT.id]);
    expect(initialPhones(card("x", { phone_relative_ids: [BAKYT.id, NO_PHONE.id] }), relatives)).toEqual([BAKYT.id]);
  });
});

describe("карточка «Если я потерялся» в кабинете (ТЗ 6.1, 8.17, задача 5.5)", () => {
  it("создание: имя без фамилии, 1–2 телефона, предпросмотр на двух языках, затем PDF и страница нашедшего", async () => {
    renderPage();
    const user = userEvent.setup();
    const name = await screen.findByLabelText("Имя на карточке");
    expect(name).toHaveValue("Апа");
    expect(screen.getByText("QR появится после создания")).toBeInTheDocument();
    // Предпросмотр: язык близкого (ky) — первым.
    const preview = screen.getByRole("figure");
    expect(within(preview).getByText("Мага жардам керек болушу мүмкүн")).toBeInTheDocument();
    expect(within(preview).getByText("Мне может понадобиться помощь")).toBeInTheDocument();
    expect(within(preview).getByText("Айпери: +996 555 000 002")).toBeInTheDocument();

    const nurlan = screen.getByRole("checkbox", { name: /Нурлан/ });
    const bakyt = screen.getByRole("checkbox", { name: /Бакыт/ });
    expect(screen.queryByRole("checkbox", { name: /Соседка/ })).toBeNull();
    await user.click(nurlan);
    expect(bakyt).toBeDisabled(); // не больше двух
    await user.clear(name);
    await user.type(name, "Гүлнара апа");
    await user.click(screen.getByRole("checkbox", { name: /проблемы с памятью/ }));
    await user.click(screen.getByRole("button", { name: "Создать карточку" }));

    expect(await screen.findByText("Карточка готова. Скачайте PDF и распечатайте")).toBeInTheDocument();
    expect(await sent("POST", `/api/recipients/${RID}/id-card`)[0]!.json()).toEqual({
      shown_name: "Гүлнара апа", phone_relative_ids: [AIPERI.id, NURLAN.id], show_memory_line: true, show_address: false,
    });
    expect(await screen.findByRole("img", { name: "QR-код со ссылкой на страницу нашедшего" })).toBeInTheDocument();
    const open = screen.getByRole("link", { name: "Открыть страницу нашедшего" });
    expect(open.getAttribute("href")).toMatch(/^https:\/\/es\.example\/found\/token-/);
    expect(open).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("PDF скачивается с авторизацией и выбранным языком первым", async () => {
    state = { card: card("c1"), scans: [] };
    const createObjectURL = vi.fn(() => "blob:card");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    renderPage();
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText("Какой язык первым"), "ru");
    await user.click(screen.getByRole("button", { name: "Скачать PDF для печати" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    const [request] = sent("GET", `/api/recipients/${RID}/id-card.pdf`);
    expect(new URL(request!.url).searchParams.get("lang")).toBe("ru");
    expect(createObjectURL).toHaveBeenCalled();
    click.mockRestore();
  });

  it("перевыпуск только после подтверждения: старый QR перестанет работать", async () => {
    state = { card: card("c1"), scans: [] };
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Сохранить и перевыпустить" }));
    expect(screen.getByText(/QR на уже распечатанных карточках перестанет работать/)).toBeInTheDocument();
    expect(sent("POST", `/api/recipients/${RID}/id-card`)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Перевыпустить" }));
    expect(await screen.findByText(/Карточка перевыпущена/)).toBeInTheDocument();
    expect(sent("POST", `/api/recipients/${RID}/id-card`)).toHaveLength(1);
  });

  it("адрес: без адреса дома выключен; с адресом — предупреждение о приватности", async () => {
    renderPage();
    const box = await screen.findByRole("checkbox", { name: "Показывать адрес дома нашедшему" });
    expect(box).toBeDisabled();
    expect(screen.getByText("Адрес дома пока не указан")).toBeInTheDocument();
  });

  it("адрес включён — предупреждение выделено и уходит в запрос", async () => {
    recipient = { ...recipient, home_address: "Бишкек, ул. Токтогула, 1" };
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "Показывать адрес дома нашедшему" }));
    expect(screen.getByText(/Адрес увидит любой, кто отсканирует QR/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Создать карточку" }));
    await waitFor(() => expect(sent("POST", `/api/recipients/${RID}/id-card`)).toHaveLength(1));
    expect(await sent("POST", `/api/recipients/${RID}/id-card`)[0]!.json()).toMatchObject({ show_address: true });
  });

  it("без родных с телефоном — подсказка и ссылка на «Родные», создать нельзя", async () => {
    relatives = [NO_PHONE];
    const router = renderPage();
    expect(await screen.findByText("Нет родных с номером телефона")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Создать карточку" })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole("link", { name: "Добавить в разделе «Родные»" }));
    expect(router.state.location.pathname).toBe(`/family/${RID}/relatives`);
  });

  it("история: открытия и сообщения, место на карте, телефон нашедшего, старые карточки; отзыв", async () => {
    state = {
      card: card("c2"),
      scans: [
        {
          id: 2, card_id: "c2", kind: "notify", created_at: "2026-12-01T10:00:00Z", lat: 42.87, lng: 74.56,
          accuracy_m: 15, finder_phone: "+996 700 123 456", message: "Мы у ЦУМа",
        },
        {
          id: 1, card_id: "c1", kind: "view", created_at: "2026-11-30T10:00:00Z", lat: null, lng: null,
          accuracy_m: null, finder_phone: null, message: null,
        },
      ],
    };
    renderPage();
    const user = userEvent.setup();
    const history = within(await screen.findByRole("region", { name: "История сканирований" }));
    const [notify, view] = history.getAllByRole("listitem");
    expect(within(notify!).getByText("Сообщили родным")).toBeInTheDocument();
    expect(within(notify!).getByRole("link", { name: "Место на карте" }).getAttribute("href")).toContain("mlat=42.87&mlon=74.56");
    expect(within(notify!).getByRole("link", { name: "+996 700 123 456" })).toHaveAttribute("href", "tel:+996700123456");
    expect(within(notify!).getByText("Сообщение: «Мы у ЦУМа»")).toBeInTheDocument();
    expect(within(view!).getByText("Открыли страницу")).toBeInTheDocument();
    expect(within(view!).getByText("старая карточка")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Отозвать карточку" }));
    const confirm = within(screen.getByRole("group", { name: /прохожий увидит/ }));
    await user.click(confirm.getByRole("button", { name: "Отозвать карточку" }));
    await waitFor(() => expect(sent("DELETE", "/api/id-cards/c2")).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Создать карточку" })).toBeInTheDocument();
  });
});
