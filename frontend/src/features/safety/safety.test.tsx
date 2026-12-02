import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { HomeScreen } from "@/elder/ElderHome";
import { deviceMeKey } from "@/elder/useDeviceMe";
import { i18n } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { CallPage } from "./CallPage";
import { callable, emergencyContacts, telHref, wayHomeUrl } from "./contacts";
import { setGeofenceState } from "./geofenceState";
import { HelpPage } from "./HelpPage";
import { HomeInfoPage } from "./HomeInfoPage";
import { sendSos, type SosDeps, type SosPhase } from "./sos";

type Relative = Schemas["DeviceRelativeOut"];
const relative = (over: Partial<Relative>): Relative => ({
  id: crypto.randomUUID(), name: "Кто-то", relation: "other", phone: null, is_emergency: false,
  note: null, avatar_url: null, voice_url: null, ...over,
});
const NURLAN = relative({ name: "Нурлан", relation: "son", phone: "+996 (555) 000-001", is_emergency: true });
const AIPERI = relative({ name: "Айпери", relation: "granddaughter", phone: "+996 555 000 002" });
const NO_PHONE = relative({ name: "Соседка", relation: "neighbor" });

const ME: Schemas["DeviceMe"] = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: "Бишкек, ул. Токтогула, 1", home_lat: 42.8746, home_lng: 74.5698, support_level: "independent",
  wears_glasses: false, hearing_aid: false, show_results_to_elder: false, checkin_enabled: false,
  checkin_deadline: "11:00:00", checked_in_today: false, fall_detection_enabled: false, consent_given: true,
  test_due: false, practiced_today: true, screenings_done: 0, messages: [],
  relatives: [NURLAN, AIPERI, NO_PHONE],
};

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("ru");
});

afterEach(() => {
  cleanup();
  setGeofenceState(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openPage(element: React.ReactNode, me: Partial<Schemas["DeviceMe"]> = {}) {
  localStorage.setItem(DEVICE_TOKEN_KEY, "token-1");
  vi.stubGlobal("fetch", () => { throw new Error("no network in this test"); });
  const client = new QueryClient();
  client.setQueryData(deviceMeKey(deviceToken.session().version), { ...ME, ...me });
  const router = createMemoryRouter([
    { path: "/app", element: <p>Главный</p> },
    { path: "/app/page", element },
  ], { initialEntries: ["/app/page"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

describe("кому звонить (ТЗ 5.2, 8.9.1)", () => {
  it("только с телефоном, экстренные первыми; для SOS — экстренные, иначе все", () => {
    expect(callable([AIPERI, NO_PHONE, NURLAN]).map((r) => r.name)).toEqual(["Нурлан", "Айпери"]);
    expect(emergencyContacts([AIPERI, NURLAN]).map((r) => r.name)).toEqual(["Нурлан"]);
    expect(emergencyContacts([AIPERI, NO_PHONE]).map((r) => r.name)).toEqual(["Айпери"]);
    expect(callable([relative({ phone: " - " })])).toEqual([]);
  });

  it("ссылки: tel без пробелов и скобок, дорога домой пешком в Google Maps", () => {
    expect(telHref("+996 (555) 000-001")).toBe("tel:+996555000001");
    expect(wayHomeUrl(42.87, 74.56)).toBe("https://www.google.com/maps/dir/?api=1&destination=42.87,74.56&travelmode=walking");
  });
});

function deps(over: Partial<SosDeps> = {}): SosDeps & { phases: SosPhase[] } {
  const phases: SosPhase[] = [];
  return {
    phases,
    now: () => new Date("2026-12-02T08:00:00Z"),
    online: () => true,
    locate: async () => ({ lat: 42.9, lng: 74.6, accuracy: 25, at: 0 }),
    post: vi.fn(async () => "sent" as const),
    onPhase: (phase) => phases.push(phase),
    ...over,
  };
}

describe("отправка SOS (ТЗ 8.9.1, 5.4)", () => {
  it("онлайн: точка и время нажатия → «Родные получили сообщение»", async () => {
    let now = new Date("2026-12-02T08:00:00Z");
    const d = deps({
      now: () => now,
      locate: async () => { now = new Date("2026-12-02T08:00:09Z"); return { lat: 42.9, lng: 74.6, accuracy: 25, at: 0 }; },
    });
    expect(await sendSos("sos", d)).toBe("sent");
    expect(d.phases).toEqual(["sending", "sent"]);
    expect(d.post).toHaveBeenCalledWith({ kind: "sos", lat: 42.9, lng: 74.6, accuracy: 25, client_ts: "2026-12-02T08:00:00.000Z" });
  });

  it("без сети — сразу офлайн-экран, ещё до поиска точки; запрос остаётся в outbox", async () => {
    let releaseLocate: (value: null) => void = () => undefined;
    const d = deps({
      online: () => false,
      locate: () => new Promise((resolve) => { releaseLocate = resolve; }),
      post: vi.fn(async () => "queued" as const),
    });
    const done = sendSos("lost", d);
    expect(d.phases).toEqual(["offline"]);
    releaseLocate(null);
    expect(await done).toBe("offline");
    expect(d.post).toHaveBeenCalledWith({ kind: "lost", client_ts: "2026-12-02T08:00:00.000Z" });
  });

  it("сеть пропала во время отправки — офлайн; сервер отказал — «не получилось»", async () => {
    expect(await sendSos("sos", deps({ post: async () => "queued" }))).toBe("offline");
    expect(await sendSos("sos", deps({ post: async () => { throw new Error("idb"); } }))).toBe("offline");
    expect(await sendSos("sos", deps({ post: async () => "drop" }))).toBe("failed");
  });
});

describe("/app/help", () => {
  it("две кнопки и «Отмена» — без отправки", async () => {
    const post = vi.fn();
    const router = openPage(<HelpPage deps={{ ...deps(), post }} />);
    expect(screen.getByRole("button", { name: "Мне плохо" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Я потерялась" })).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Отмена" })));
    expect(router.state.location.pathname).toBe("/app");
    expect(post).not.toHaveBeenCalled();
  });

  it("без сети сразу кнопки звонка экстренным и адрес; повторное нажатие не шлёт второй SOS", async () => {
    const post = vi.fn(async () => "queued" as const);
    openPage(<HelpPage deps={{ ...deps(), online: () => false, locate: () => new Promise(() => undefined), post }} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Мне плохо" })));
    expect(screen.getByRole("alert")).toHaveTextContent("Нет интернета — позвоните родным");
    const call = screen.getByRole("link", { name: /Позвонить: Нурлан/ });
    expect(call).toHaveAttribute("href", "tel:+996555000001");
    expect(screen.queryByRole("link", { name: /Айпери/ })).not.toBeInTheDocument();
    expect(screen.getByText("Бишкек, ул. Токтогула, 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Мне плохо" })).not.toBeInTheDocument();
  });

  it("отправлено — «Родные получили сообщение. Оставайтесь на месте»", async () => {
    const post = vi.fn(async (_body: Schemas["SosIn"]) => "sent" as const);
    openPage(<HelpPage deps={{ ...deps(), post }} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Я потерялась" })));
    expect(await screen.findByText("Родные получили сообщение. Оставайтесь на месте")).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ kind: "lost" });
    expect(screen.getByRole("link", { name: "Домой" })).toBeInTheDocument();
  });
});

describe("/app/call и /app/home-info", () => {
  it("родные с телефоном, экстренные первыми, кем приходится, зелёная «Позвонить»", () => {
    openPage(<CallPage />, { relatives: [AIPERI, NO_PHONE, NURLAN] });
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => within(item).getByRole("heading").textContent)).toEqual(["Нурлан", "Айпери"]);
    expect(within(items[0]!).getByText("Сын")).toBeInTheDocument();
    expect(within(items[0]!).getByRole("link", { name: "Позвонить: Нурлан" })).toHaveAttribute("href", "tel:+996555000001");
    expect(within(items[1]!).getByText("Айпери").closest("li")).toHaveTextContent("Внучка");
  });

  it("никого — подсказка вместо списка", () => {
    openPage(<CallPage />, { relatives: [NO_PHONE] });
    expect(screen.getByText(/Телефоны родных пока не добавлены/)).toBeInTheDocument();
  });

  it("адрес крупно, телефон родных, дорога домой; без дома — без кнопки", () => {
    openPage(<HomeInfoPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Мой адрес" })).toBeInTheDocument();
    expect(screen.getByText("Покажите этот экран прохожему")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "+996 (555) 000-001" })).toHaveAttribute("href", "tel:+996555000001");
    expect(screen.getByRole("link", { name: "Как дойти домой" })).toHaveAttribute("href", wayHomeUrl(42.8746, 74.5698));
    cleanup();
    openPage(<HomeInfoPage />, { home_address: null, home_lat: null, home_lng: null });
    expect(screen.getByText("Адрес пока не указан")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Как дойти домой" })).not.toBeInTheDocument();
  });
});

describe("главный экран: баннер и «Позвонить родным»", () => {
  function showHome(me: Partial<Schemas["DeviceMe"]> = {}) {
    const router = createMemoryRouter([{ path: "/app", element: <HomeScreen me={{ ...ME, ...me }} /> }], { initialEntries: ["/app"] });
    render(<RouterProvider router={router} />);
  }

  it("сервер ответил «снаружи» — мягкий баннер ведёт на «Мой дом»; устаревший ответ — нет", () => {
    act(() => setGeofenceState("outside"));
    showHome();
    expect(screen.getByRole("link", { name: "Вы далеко от дома. Показать дорогу домой?" })).toHaveAttribute("href", "/app/home-info");
    cleanup();
    act(() => setGeofenceState("outside", Date.now() - 11 * 60_000));
    showHome();
    expect(screen.queryByText(/Вы далеко от дома/)).not.toBeInTheDocument();
    cleanup();
    act(() => setGeofenceState("inside"));
    showHome();
    expect(screen.queryByText(/Вы далеко от дома/)).not.toBeInTheDocument();
  });

  it("«Простой экран» звонит первому экстренному контакту, без телефонов — открывает список", () => {
    showHome({ support_level: "supervised" });
    expect(screen.getByRole("link", { name: "Позвонить родным" })).toHaveAttribute("href", "tel:+996555000001");
    cleanup();
    showHome({ support_level: "supervised", relatives: [NO_PHONE] });
    expect(screen.getByRole("link", { name: "Позвонить родным" })).toHaveAttribute("href", "/app/call");
  });
});
