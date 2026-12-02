import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import type { Fix } from "@/features/safety/heartbeat";
import { i18n } from "@/i18n";
import { recipientFixture } from "@/test/recipient";

import { SafetyPage } from "./SafetyPage";

type Point = { lat: number; lng: number };

// Leaflet в jsdom не нужен: карта заменена кнопкой «клик по карте» и описанием точки.
vi.mock("./SafetyMap", () => ({
  HomeMap: ({ label, onPick }: { label: string; onPick: (point: Point) => void }) => (
    <button type="button" onClick={() => onPick({ lat: 42.87, lng: 74.6 })}>{label}</button>
  ),
  WhereMap: ({ label, last, track }: { label: string; last: Point | null; track: Point[] }) => (
    <div role="img" aria-label={label} data-last={last ? `${last.lat},${last.lng}` : ""} data-track={track.length} />
  ),
}));

const RID = recipientFixture.id;
const MINUTE = 60_000;
const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const sent = (method: string, path: string) =>
  fetchMock.mock.calls.map(([r]) => r).filter((r) => r.method === method && new URL(r.url).pathname === path);

let recipient: Schemas["RecipientOut"];
let location: Schemas["LocationOut"];
let alerts: Schemas["AlertOut"][];

function point(minutesAgo: number, lat = 42.8746, lng = 74.5698): Schemas["LocationPointOut"] {
  return { lat, lng, accuracy_m: 18.4, at: new Date(Date.now() - minutesAgo * MINUTE).toISOString() };
}

function serve() {
  fetchMock.mockImplementation(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === `/api/recipients/${RID}` && request.method === "GET") return Response.json(recipient);
    if (pathname === `/api/recipients/${RID}` && request.method === "PATCH") {
      recipient = { ...recipient, ...((await request.clone().json()) as Partial<Schemas["RecipientOut"]>) };
      return Response.json(recipient);
    }
    if (pathname === `/api/recipients/${RID}/checklists`) {
      const body = (await request.clone().json()) as Schemas["ChecklistsPatch"];
      recipient = { ...recipient, os_setup: { ...recipient.os_setup, ...body.os_setup } };
      return Response.json({ home_checklist: recipient.home_checklist, os_setup: recipient.os_setup });
    }
    if (pathname === `/api/recipients/${RID}/location`) return Response.json(location);
    if (pathname === `/api/recipients/${RID}/alerts`) return Response.json({ items: alerts, next_before: null });
    throw new Error(`Unexpected ${request.method} ${pathname}`);
  });
}

function renderPage(locate: () => Promise<Fix | null> = async () => null) {
  const router = createMemoryRouter([
    { path: "/family/:rid/safety", element: <SafetyPage locate={locate} /> },
    { path: "/family/:rid/card", element: <h1>Карточка</h1> },
  ], { initialEntries: [`/family/${RID}/safety`] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const section = async (name: string) => within(await screen.findByRole("region", { name }));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  recipient = { ...recipientFixture };
  location = {
    last: null, points: [], geofence_state: "unknown", geofence_state_changed_at: null,
    safe_zone_enabled: false, safe_zone_radius_m: 200, home_lat: null, home_lng: null,
  };
  alerts = [];
  serve();
});
afterEach(() => vi.unstubAllGlobals());

describe("дом и домашняя зона (ТЗ 6.1, 8.9)", () => {
  it("точка кликом по карте, адрес, радиус, слежение за выходом — одним сохранением", async () => {
    renderPage();
    const user = userEvent.setup();
    const home = within(await screen.findByRole("region", { name: "Дом и домашняя зона" }));
    expect(home.getByText("Точка дома не выбрана")).toBeInTheDocument();
    const zone = home.getByRole("checkbox", { name: "Следить за выходом из зоны" });
    expect(zone).toBeDisabled();

    await user.click(await home.findByRole("button", { name: "Карта: нажмите, чтобы поставить точку дома" }));
    expect(home.getByText("Точка дома: 42.87000, 74.60000")).toBeInTheDocument();
    await user.type(home.getByLabelText("Адрес дома"), "  Бишкек, ул. Токтогула, 1 ");
    const radius = home.getByRole("slider");
    expect(radius).toHaveAttribute("min", "100");
    expect(radius).toHaveAttribute("max", "2000");
    fireEvent.change(radius, { target: { value: "800" } });
    expect(home.getByText("Радиус зоны: 800 м")).toBeInTheDocument();
    await user.click(zone);
    await user.click(home.getByRole("button", { name: "Сохранить дом и зону" }));

    await waitFor(() => expect(sent("PATCH", `/api/recipients/${RID}`)).toHaveLength(1));
    expect(await sent("PATCH", `/api/recipients/${RID}`)[0]!.json()).toEqual({
      home_address: "Бишкек, ул. Токтогула, 1", home_lat: 42.87, home_lng: 74.6, safe_zone_enabled: true, safe_zone_radius_m: 800,
    });
    expect(await home.findByText("Сохранено")).toBeInTheDocument();
  });

  it("«Моё текущее местоположение» ставит точку; без геолокации — понятная ошибка", async () => {
    const fixes: (Fix | null)[] = [null, { lat: 42.9, lng: 74.55, accuracy: 12, at: 0 }];
    renderPage(async () => fixes.shift() ?? null);
    const user = userEvent.setup();
    const home = within(await screen.findByRole("region", { name: "Дом и домашняя зона" }));
    await user.click(home.getByRole("button", { name: "Моё текущее местоположение" }));
    expect(await home.findByRole("alert")).toHaveTextContent("Не удалось определить место");
    await user.click(home.getByRole("button", { name: "Моё текущее местоположение" }));
    expect(await home.findByText("Точка дома: 42.90000, 74.55000")).toBeInTheDocument();
    expect(home.queryByRole("alert")).toBeNull();
  });

  it("радиус больше шкалы из API не перезаписывается, пока ползунок не трогали", async () => {
    recipient = { ...recipient, home_lat: 42.8, home_lng: 74.6, safe_zone_radius_m: 3000, safe_zone_enabled: true };
    renderPage();
    const user = userEvent.setup();
    const home = within(await screen.findByRole("region", { name: "Дом и домашняя зона" }));
    expect(home.getByText("Радиус зоны: 2000 м")).toBeInTheDocument();
    await user.click(home.getByRole("button", { name: "Сохранить дом и зону" }));
    await waitFor(() => expect(sent("PATCH", `/api/recipients/${RID}`)).toHaveLength(1));
    expect(await sent("PATCH", `/api/recipients/${RID}`)[0]!.json()).not.toHaveProperty("safe_zone_radius_m");
  });
});

describe("где сейчас (ТЗ 6.1, 8.26)", () => {
  it("свежая точка: время, точность, состояние зоны, трек за сутки — без подсказки", async () => {
    location = {
      ...location, last: point(5), points: [point(50, 42.86), point(20, 42.87), point(5)],
      safe_zone_enabled: true, geofence_state: "outside", home_lat: 42.8, home_lng: 74.6,
    };
    renderPage();
    const where = within(await screen.findByRole("region", { name: "Где сейчас" }));
    expect(await where.findByText(/Обновлено 5 минут назад/)).toBeInTheDocument();
    expect(where.getByText(/точность ±18 м/)).toBeInTheDocument();
    expect(where.getByText("За пределами домашней зоны")).toBeInTheDocument();
    expect(where.getByRole("link", { name: "Открыть на большой карте" }).getAttribute("href")).toContain("mlat=42.8746");
    const map = await where.findByRole("img", { name: "Карта: последняя точка и 3 точки трека за сутки" });
    expect(map).toHaveAttribute("data-track", "3");
    expect(where.queryByText(/Приложение закрыто/)).toBeNull();
    const [request] = fetchMock.mock.calls.map(([r]) => r).filter((r) => new URL(r.url).pathname.endsWith("/location"));
    expect(new URL(request!.url).searchParams.get("hours")).toBe("24");
  });

  it("точка старше 30 минут или её нет — подсказка про Google Карты / Локатор", async () => {
    location = { ...location, last: point(45), points: [point(45)] };
    renderPage();
    const where = within(await screen.findByRole("region", { name: "Где сейчас" }));
    expect(await where.findByText("Приложение закрыто. Посмотрите геопозицию в Google Картах / Локаторе, если вы её настроили.")).toBeInTheDocument();
    expect(where.queryByText(/В домашней зоне|За пределами/)).toBeNull(); // зона выключена
  });

  it("геопозиции ещё не было", async () => {
    renderPage();
    const where = within(await screen.findByRole("region", { name: "Где сейчас" }));
    expect(await where.findByText(/Телефон ещё не присылал геопозицию/)).toBeInTheDocument();
    expect(where.getByText(/Приложение закрыто/)).toBeInTheDocument();
  });
});

describe("падения и утренняя отметка (ТЗ 8.9.3, 8.19)", () => {
  it("детектор падений: переключатель и честное описание ограничений", async () => {
    renderPage();
    const user = userEvent.setup();
    const falls = within(await screen.findByRole("region", { name: "Падения" }));
    expect(falls.getByText(/только пока приложение «Эс» открыто/)).toBeInTheDocument();
    expect(falls.getByText(/не медицинский браслет/)).toBeInTheDocument();
    await user.click(falls.getByRole("checkbox", { name: "Детектор падений" }));
    await waitFor(() => expect(sent("PATCH", `/api/recipients/${RID}`)).toHaveLength(1));
    expect(await sent("PATCH", `/api/recipients/${RID}`)[0]!.json()).toEqual({ fall_detection_enabled: true });
    await waitFor(() => expect(falls.getByRole("checkbox", { name: "Детектор падений" })).toBeChecked());
  });

  it("отметка: включить и срок; время не раньше 05:00; подсказка для «Под присмотром»", async () => {
    recipient = { ...recipient, support_level: "supervised" };
    renderPage();
    const user = userEvent.setup();
    const checkin = within(await screen.findByRole("region", { name: "Утренняя отметка" }));
    expect(checkin.getByText(/отметка по умолчанию выключена/)).toBeInTheDocument();
    const deadline = checkin.getByLabelText("Ждём отметку до");
    expect(deadline).toBeDisabled();
    await user.click(checkin.getByRole("checkbox", { name: "Ждать утреннюю отметку" }));
    fireEvent.change(deadline, { target: { value: "04:30" } });
    await user.click(checkin.getByRole("button", { name: "Сохранить" }));
    expect(checkin.getByText("Укажите время позже 05:00")).toBeInTheDocument();
    expect(sent("PATCH", `/api/recipients/${RID}`)).toHaveLength(0);

    fireEvent.change(deadline, { target: { value: "10:30" } });
    await user.click(checkin.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(sent("PATCH", `/api/recipients/${RID}`)).toHaveLength(1));
    expect(await sent("PATCH", `/api/recipients/${RID}`)[0]!.json()).toEqual({ checkin_enabled: true, checkin_deadline: "10:30" });
  });
});

describe("«Если приложение закрыто» и история (ТЗ 8.26, 6.1)", () => {
  it("отметки «Сделано» сохраняются в чек-лист, инструкции для Android и iPhone", async () => {
    recipient = { ...recipient, os_setup: { location: true } };
    renderPage();
    const user = userEvent.setup();
    const os = within(await screen.findByRole("region", { name: "Если приложение закрыто" }));
    expect(os.getByText(/видит геопозицию, только пока оно открыто/)).toBeInTheDocument();
    expect(os.getByText("Настроено 1 из 5")).toBeInTheDocument();
    const boxes = os.getAllByRole("checkbox", { name: "Сделано" });
    expect(boxes).toHaveLength(5);
    expect(boxes[0]).toBeChecked();
    expect(boxes[1]).toHaveAccessibleDescription("Экстренный SOS телефона");
    await user.click(boxes[1]!);
    await waitFor(() => expect(sent("PATCH", `/api/recipients/${RID}/checklists`)).toHaveLength(1));
    expect(await sent("PATCH", `/api/recipients/${RID}/checklists`)[0]!.json()).toEqual({ os_setup: { sos: true } });
    expect(await os.findByText("Настроено 2 из 5")).toBeInTheDocument();

    const howTo = os.getAllByText("Как настроить: Android и iPhone")[0]!;
    await user.click(howTo);
    const details = howTo.closest("details")!;
    expect(within(details).getByRole("heading", { name: "Android" })).toBeInTheDocument();
    expect(within(details).getByRole("heading", { name: "iPhone" })).toBeInTheDocument();
    expect(details).toHaveTextContent("Локатор");
  });

  it("история: SOS, падения, зона, нашедшие, отметка — одним запросом; ссылки на тревоги и карточку", async () => {
    alerts = [{
      id: "a1", kind: "fall", severity: "critical", created_at: new Date(Date.now() - 10 * MINUTE).toISOString(),
      acknowledged_at: null, acknowledged_by: null, payload: {}, text: "Похоже, Апа упала",
    }];
    const router = renderPage();
    const history = within(await screen.findByRole("region", { name: "История событий" }));
    expect(await history.findByText("Похоже, Апа упала")).toBeInTheDocument();
    const [request] = fetchMock.mock.calls.map(([r]) => r).filter((r) => new URL(r.url).pathname.endsWith("/alerts"));
    expect(new URL(request!.url).searchParams.getAll("kind")).toEqual([
      "sos", "lost", "fall", "geofence_exit", "geofence_return", "lost_found", "checkin_missed",
    ]);
    expect(history.getByRole("link", { name: "Все тревоги" })).toHaveAttribute("href", `/family/${RID}/alerts`);
    await userEvent.setup().click(history.getByRole("link", { name: /в разделе «Карточка»/ }));
    expect(router.state.location.pathname).toBe(`/family/${RID}/card`);
  });

  it("событий нет", async () => {
    renderPage();
    expect(await (await section("История событий")).findByText("Событий пока не было")).toBeInTheDocument();
  });
});
