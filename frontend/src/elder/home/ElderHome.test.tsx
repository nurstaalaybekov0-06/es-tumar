import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { ElderHome, HomeScreen } from "../ElderHome";
import { ElderShell } from "../ElderShell";
import { RequireDevice } from "../RequireDevice";

const ME: Schemas["DeviceMe"] = {
  id: "r1",
  display_name: "Апа",
  locale: "ru",
  grammatical_gender: "f",
  timezone: "Asia/Bishkek",
  home_address: null,
  home_lat: null,
  home_lng: null,
  support_level: "independent",
  wears_glasses: false,
  hearing_aid: false,
  show_results_to_elder: false,
  checkin_enabled: false,
  checkin_deadline: "11:00:00",
  checked_in_today: false,
  fall_detection_enabled: false,
  consent_given: true,
  test_due: false,
  practiced_today: true,
  screenings_done: 0, messages: [], relatives: [],
};

function show(over: Partial<Schemas["DeviceMe"]>) {
  const router = createMemoryRouter([{ path: "/app", element: <HomeScreen me={{ ...ME, ...over }} /> }], { initialEntries: ["/app"] });
  render(<RouterProvider router={router} />);
}

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T03:05:00Z")); // 09:05 утра в Бишкеке
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tiles = () => within(screen.queryByRole("navigation") ?? document.createElement("nav")).queryAllByRole("link");

describe("главный экран пожилого по режимам (ТЗ 5.2, 8.16)", () => {
  it("«Самостоятельно»: время, дата, часть суток, приветствие, 4 плитки, «Помощь», язык", () => {
    show({ support_level: "independent" });
    expect(screen.getByTestId("elder-time")).toHaveTextContent("09:05");
    expect(screen.getByTestId("elder-time")).toHaveClass("text-elder-time");
    expect(screen.getByText("понедельник, 30 ноября")).toBeInTheDocument();
    expect(screen.getByText("Сейчас утро")).toBeInTheDocument();
    expect(screen.getByText("Здравствуйте, Апа!")).toBeInTheDocument();
    expect(tiles().map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Занятия", "/app/practice"], ["Кто это?", "/app/who"], ["Позвонить", "/app/call"], ["Мой дом", "/app/home-info"],
    ]);
    for (const tile of tiles()) expect(tile).toHaveClass("min-h-tile");
    const help = screen.getByRole("link", { name: "Помощь" });
    expect(help).toHaveClass("border-danger", "bg-danger-hover", "text-on-danger", "min-h-control-lg", "w-full");
    expect(help).toHaveAttribute("href", "/app/help");
    const languages = within(screen.getByRole("group", { name: "Язык" })).getAllByRole("button");
    expect(languages.map((button) => button.textContent)).toEqual(["Кыргызча", "Русский"]);
    for (const button of languages) expect(button).toHaveClass("min-h-control-lg");
    expect(screen.queryByRole("link", { name: /Пора пройти проверку/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Домой" })).not.toBeInTheDocument(); // на главном «Домой» не нужен
  });

  it("«Самостоятельно» с test_due — баннер проверки", () => {
    show({ support_level: "independent", test_due: true });
    expect(screen.getByRole("link", { name: /Пора пройти проверку/ })).toHaveAttribute("href", "/app/check");
  });

  it("«С поддержкой»: время и дата, 4 плитки и «Помощь»; баннер проверки — вместе с родственником (QUESTION-13)", () => {
    show({ support_level: "supported", test_due: true });
    expect(screen.getByText("понедельник, 30 ноября")).toBeInTheDocument();
    expect(tiles().map((a) => a.textContent)).toEqual(["Позвонить", "Кто это?", "Мой дом", "Занятия"]);
    expect(screen.queryByText("Здравствуйте, Апа!")).not.toBeInTheDocument();
    expect(screen.queryByText("Сейчас утро")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Пора пройти проверку/ })).toHaveAttribute("href", "/app/check");
    expect(screen.getByRole("link", { name: "Помощь" })).toBeInTheDocument();
  });

  it("метка «сегодня» у «Занятий», пока сегодня не занимались (ТЗ 5.2)", () => {
    show({ support_level: "independent", practiced_today: false });
    expect(screen.getByRole("link", { name: /Занятия/ })).toHaveTextContent("Занятиясегодня");
    cleanup();
    show({ support_level: "supported", practiced_today: true });
    expect(screen.getByRole("link", { name: /Занятия/ })).toHaveTextContent(/^Занятия$/);
  });

  it("«Под присмотром»: «Простой экран» — очень крупное время, две огромные кнопки, без плиток", () => {
    show({ support_level: "supervised", test_due: true });
    expect(screen.getByTestId("elder-time")).toHaveClass("text-elder-hero");
    expect(screen.getByText("Сейчас утро")).toBeInTheDocument();
    expect(screen.getByText("понедельник, 30 ноября")).toHaveClass("text-elder-h");
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    const call = screen.getByRole("link", { name: "Позвонить родным" });
    const help = screen.getByRole("link", { name: "Помощь" });
    expect(call).toHaveAttribute("href", "/app/call");
    expect(help).toHaveClass("border-danger", "bg-danger-hover");
    for (const action of [call, help]) {
      expect(action).toHaveClass("min-h-control-xl", "text-elder-h");
      expect(action).not.toHaveClass("text-elder-lg");
    }
    expect(screen.queryByText(/Пора пройти проверку/)).not.toBeInTheDocument();
  });

  it("кыргызский интерфейс — дата и подписи на кыргызском", async () => {
    await i18n.changeLanguage("ky");
    show({ support_level: "independent" });
    expect(screen.getByText("30-ноябрь, дүйшөмбү")).toBeInTheDocument();
    expect(screen.getByText("Азыр эртең менен")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Жардам" })).toBeInTheDocument();
  });

  it("меняет минуту, дату и часть суток по границам времени подопечного", () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-11-30T20:59:59.750Z")); // 23:59 в Москве
    show({ timezone: "Europe/Moscow" });
    expect(screen.getByTestId("elder-time")).toHaveTextContent("23:59");
    expect(screen.getByText("понедельник, 30 ноября")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(250));
    expect(screen.getByTestId("elder-time")).toHaveTextContent("00:00");
    expect(screen.getByText("вторник, 1 декабря")).toBeInTheDocument();
    vi.setSystemTime(new Date("2026-12-01T01:59:59.750Z")); // 04:59 в Москве, вкладка была в фоне
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.getByText("Сейчас ночь")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(250));
    expect(screen.getByTestId("elder-time")).toHaveTextContent("05:00");
    expect(screen.getByText("Сейчас утро")).toBeInTheDocument();
  });
});

function openHome(over: Partial<Schemas["DeviceMe"]> | (() => Partial<Schemas["DeviceMe"]>) = {}) {
  const token = crypto.randomUUID();
  localStorage.setItem(DEVICE_TOKEN_KEY, token);
  const heartbeat = vi.fn<(request: Request) => Promise<Response>>().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/device/heartbeat") return heartbeat(request);
    if (path === "/api/device/me") return Response.json({ ...ME, ...(typeof over === "function" ? over() : over) });
    if (path === "/api/device/today") return Response.json({ server_time: new Date().toISOString(), events: [] });
    throw new Error(`Unexpected request: ${request.url}`);
  });
  const router = createMemoryRouter([{
    path: "/app", element: <ElderShell />, children: [{
      element: <RequireDevice />, children: [
        { index: true, element: <ElderHome /> },
        { path: "help", element: <p>SOS</p> },
      ],
    }],
  }], { initialEntries: ["/app"] });
  const view = render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { heartbeat, token, router, unmount: view.unmount };
}

it("метка «сегодня» возвращается на открытом экране при смене местного дня", async () => {
  vi.setSystemTime(new Date("2026-11-30T17:59:45Z")); // до полуночи в Бишкеке
  let practiced = true;
  openHome(() => ({ practiced_today: practiced }));
  expect(await screen.findByRole("link", { name: "Занятия" })).toBeInTheDocument();
  practiced = false;
  vi.setSystemTime(new Date("2026-11-30T18:00:00Z"));
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect((await screen.findByText("сегодня")).closest("a")).toHaveAttribute("href", "/app/practice");
});

it("heartbeat отправляется один раз на открытие в StrictMode, при ошибке сети экран остаётся доступен", async () => {
  const { heartbeat, token, router } = openHome();
  expect(await screen.findByText("Здравствуйте, Апа!")).toBeInTheDocument();
  await waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(1));
  const request = heartbeat.mock.calls[0]![0];
  expect(request.method).toBe("POST");
  expect(request.headers.get("X-Device-Token")).toBe(token);
  expect(await request.json()).toEqual({ client_ts: "2026-11-30T03:05:00.000Z" });
  expect(screen.getByRole("link", { name: "Помощь" })).toBeInTheDocument();
  await act(() => router.navigate("/app/help"));
  await act(() => router.navigate("/app"));
  await waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(2));
});

it("открывает язык подопечного и сохраняет выбор на его телефоне отдельно от языка сайта", async () => {
  localStorage.setItem("es.lang", "ru");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const first = openHome({ locale: "ky" });
  expect(await screen.findByText("Саламатсызбы, Апа!")).toBeInTheDocument();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Русский" })));
  expect(screen.getByRole("button", { name: "Русский" })).toHaveAttribute("aria-pressed", "true");
  expect(document.documentElement.lang).toBe("ru");
  first.unmount();

  const again = openHome({ locale: "ky" });
  expect(await screen.findByText("Здравствуйте, Апа!")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Кыргызча" }));
  expect(await screen.findByText("Саламатсызбы, Апа!")).toBeInTheDocument();
  expect(localStorage.getItem("es.lang")).toBe("ru");
  again.unmount();

  openHome({ id: "r2", locale: "ru" });
  expect(await screen.findByText("Здравствуйте, Апа!")).toBeInTheDocument();
});
