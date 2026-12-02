import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { homeLoader } from "@/app/routes";
import { i18n } from "@/i18n";
import { indexedDbStore } from "@/lib/deviceToken";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { ConsentPage } from "./ConsentPage";
import { ElderShell } from "./ElderShell";
import { PairPage } from "./PairPage";
import { RequireDevice } from "./RequireDevice";
import { SetupPage } from "./setup/SetupPage";

const ME = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: null, home_lat: null, home_lng: null, support_level: "independent", wears_glasses: false,
  hearing_aid: false, show_results_to_elder: false, checkin_enabled: false, checkin_deadline: "11:00:00",
  checked_in_today: false, fall_detection_enabled: false, consent_given: true, test_due: false, practiced_today: false, screenings_done: 0,
};

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: "/app",
        element: <ElderShell />,
        children: [
          { path: "pair", element: <PairPage /> },
          {
            element: <RequireDevice />,
            children: [
              { index: true, element: <p>HOME</p> },
              { path: "consent", element: <ConsentPage /> },
              { path: "setup", element: <SetupPage /> },
              { path: "*", element: <p>PRIVATE</p> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const consentQuestion = "Ваши родные установили это приложение, чтобы помогать вам. Вы согласны?";

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  // Наблюдатель напоминаний (4.4) опрашивает `/device/today` — отвечаем отдельно, не трогая очередь ответов теста.
  vi.stubGlobal("fetch", (request: Request) =>
    new URL(request.url).pathname === "/api/device/today"
      ? Promise.resolve(json({ server_time: new Date().toISOString(), events: [] }))
      : fetchMock(request));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function changeTokenInAnotherTab(token: string) {
  const oldValue = localStorage.getItem(DEVICE_TOKEN_KEY);
  await act(async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, token);
    window.dispatchEvent(new StorageEvent("storage", {
      key: DEVICE_TOKEN_KEY, storageArea: localStorage, oldValue, newValue: token,
    }));
  });
}

describe("оболочка пожилого: токен и 401 (ТЗ 5.2, задача 2.7)", () => {
  it.each(["/app", "/app/setup", "/app/consent", "/app/call"])("без токена %s ведёт на /app/pair", async (path) => {
    const router = renderAt(path);
    expect(await screen.findByRole("heading", { name: "Подключение телефона" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app/pair");
  });

  it("код из QR (?code=) уже в полях", async () => {
    renderAt("/app/pair?code=482913");
    const fields = await screen.findAllByRole("textbox");
    expect(fields.map((f) => (f as HTMLInputElement).value).join("")).toBe("482913");
    expect(fields[0]).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByRole("button", { name: "Подключить" })).toBeEnabled();
  });

  it("запуск PWA с / восстанавливает токен из резервной копии", async () => {
    vi.spyOn(indexedDbStore, "get").mockResolvedValueOnce("backup-token");
    const redirect = await homeLoader();
    expect(redirect?.headers.get("Location")).toBe("/app");
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBe("backup-token");
  });

  it("без согласия защищённый экран переводит на экран согласия", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockImplementation(async () => json({ ...ME, consent_given: false }));
    const router = renderAt("/app/call");
    expect(await screen.findByRole("heading", { name: consentQuestion })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app/consent");
  });

  it("401 от API телефона: токен стёрт, переход на /app/pair", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockImplementation(async () => json(ME));
    const router = renderAt("/app");
    expect(await screen.findByText("HOME")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0].headers.get("X-Device-Token")).toBe("tok");
    await act(async () => {
      fetchMock.mockResolvedValueOnce(json({}, 401));
      await api.GET("/api/device/me");
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/pair"));
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBeNull();
  });

  it("перепривязка в соседней вкладке повторно проверяет согласие", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "old");
    fetchMock.mockResolvedValueOnce(json(ME)).mockResolvedValueOnce(json({ ...ME, id: "r2", consent_given: false }));
    renderAt("/app");
    expect(await screen.findByText("HOME")).toBeInTheDocument();
    await changeTokenInAnotherTab("new");
    expect(await screen.findByRole("heading", { name: consentQuestion })).toBeInTheDocument();
    expect(screen.queryByText("HOME")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([request]) => request.headers.get("X-Device-Token"))).toEqual(["old", "new"]);
  });
});

describe("привязка телефона", () => {
  it("поддерживает переход между цифрами, удаление и вставку кода", async () => {
    const user = userEvent.setup();
    renderAt("/app/pair");
    const first = screen.getByRole("textbox", { name: "Цифра 1 из 6" });
    const second = screen.getByRole("textbox", { name: "Цифра 2 из 6" });
    await user.type(first, "4");
    expect(second).toHaveFocus();
    await user.keyboard("{Backspace}");
    expect(first).toHaveValue("");
    expect(first).toHaveFocus();

    fireEvent.paste(second, { clipboardData: { getData: () => "82" } });
    expect(first).toHaveValue("");
    expect(second).toHaveValue("8");
    expect(screen.getByRole("textbox", { name: "Цифра 3 из 6" })).toHaveValue("2");
    fireEvent.paste(second, { clipboardData: { getData: () => "482 913" } });
    expect(screen.getAllByRole<HTMLInputElement>("textbox").map(({ value }) => value).join("")).toBe("482913");
  });

  it("успешно отправляет код один раз, сохраняет токен и открывает настройку на языке подопечного", async () => {
    const backup = vi.spyOn(indexedDbStore, "set").mockResolvedValue(undefined);
    fetchMock.mockResolvedValueOnce(json({ device_token: "fresh", recipient: { id: "r1", locale: "ky", display_name: "Апа" } }));
    fetchMock.mockResolvedValueOnce(json({ ...ME, locale: "ky", consent_given: false }));
    const router = renderAt("/app/pair?code=482913");
    const connect = screen.getByRole("button", { name: "Подключить" });
    fireEvent.click(connect);
    fireEvent.click(connect);
    expect(await screen.findByRole("heading", { name: "Телефонду тууралоо" })).toBeInTheDocument();
    const requests = fetchMock.mock.calls.map(([request]) => request);
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/api/device/pair", "/api/device/me"]);
    expect(await requests[0]?.json()).toEqual({ code: "482913" });
    expect(requests[0]?.headers.has("X-Device-Token")).toBe(false);
    expect(requests[1]?.headers.get("X-Device-Token")).toBe("fresh");
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBe("fresh");
    expect(backup).toHaveBeenCalledExactlyOnceWith(DEVICE_TOKEN_KEY, "fresh");
    expect(router.state.location).toMatchObject({ pathname: "/app/setup", search: "" });
  });

  it.each([
    [400, /Код не подошёл/],
    [429, /Слишком много попыток/],
    [503, /Нет связи с сервером/],
    [null, /Нет связи с сервером/],
  ])("при ошибке %s сохраняет введённый код и даёт повторить попытку", async (status, expected) => {
    if (status) fetchMock.mockResolvedValueOnce(json({}, status));
    else fetchMock.mockRejectedValueOnce(new TypeError("network"));
    const router = renderAt("/app/pair?code=482913");
    await userEvent.click(screen.getByRole("button", { name: "Подключить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(expected);
    expect(screen.getByRole("button", { name: "Подключить" })).toBeEnabled();
    expect(screen.getAllByRole<HTMLInputElement>("textbox").map(({ value }) => value).join("")).toBe("482913");
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBeNull();
    expect(router.state.location.pathname).toBe("/app/pair");
  });
});

describe("согласие и настройка телефона", () => {
  it("озвучивает согласие, даёт повторить после ошибки и открывает главный экран после 204", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockResolvedValueOnce(json({ ...ME, consent_given: false }))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const router = renderAt("/app/consent");
    expect(await screen.findByRole("heading", { name: consentQuestion })).toHaveFocus();
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    expect(play).toHaveBeenCalledOnce();
    expect(play.mock.contexts[0]).toHaveAttribute("src", "/audio/ru/consent_question.mp3");
    await userEvent.click(screen.getByRole("button", { name: "Послушать" }));
    expect(play).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole("button", { name: "Да" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Не получилось сохранить/);
    expect(router.state.location.pathname).toBe("/app/consent");
    await userEvent.click(screen.getByRole("button", { name: "Да" }));
    expect(await screen.findByText("HOME")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app");
    expect(fetchMock.mock.calls.slice(1).map(([request]) => [request.method, new URL(request.url).pathname, request.headers.get("X-Device-Token")])).toEqual([
      ["POST", "/api/device/consent", "tok"], ["POST", "/api/device/consent", "tok"],
    ]);
  });

  it("просит доступ только по нажатию, останавливает медиадорожки и показывает ошибки", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockResolvedValue(json(ME));
    const askMotion = vi.fn().mockResolvedValue("granted");
    const askNotifications = vi.fn().mockRejectedValue(new Error("permission unavailable"));
    vi.stubGlobal("DeviceMotionEvent", class { static requestPermission = askMotion; });
    vi.stubGlobal("Notification", { permission: "default", requestPermission: askNotifications });
    const stop = vi.fn();
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getTracks: () => [{ stop }, { stop }] })
      .mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
    const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });

    try {
      renderAt("/app/setup");
      const allow = (description: string | RegExp) => screen.findByRole("button", { name: "Разрешить", description });
      const motion = await allow(/Датчики движения/);
      expect(askMotion).not.toHaveBeenCalled();
      expect(askNotifications).not.toHaveBeenCalled();
      expect(getUserMedia).not.toHaveBeenCalled();
      fireEvent.click(motion);
      expect(askMotion).toHaveBeenCalledOnce();
      await userEvent.click(await allow("Камера"));
      await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
      await userEvent.click(await allow(/Микрофон/));
      expect(await screen.findByText(/Запрещено — включите/)).toBeInTheDocument();
      expect(getUserMedia.mock.calls).toEqual([[{ video: true }], [{ audio: true }]]);
      await userEvent.click(await allow(/Уведомления/));
      expect(await screen.findByText(/Проверка не удалась/)).toBeInTheDocument();
      vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error("blocked audio"));
      const check = screen.getByRole("button", { name: "Проверить" });
      await userEvent.click(check);
      expect(await screen.findByText(/Звук не проигрался/)).toBeInTheDocument();
      await userEvent.click(check);
      expect(await screen.findByText(/Звук проигран/)).toBeInTheDocument();
    } finally {
      if (original) Object.defineProperty(navigator, "mediaDevices", original);
      else Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("хранит «Сделано» для текущего подопечного и разрешает закончить настройку", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockResolvedValueOnce(json({ ...ME, consent_given: false }));
    const router = renderAt("/app/setup");
    const findDone = () => screen.findByRole("button", { name: "Сделано", description: "Передача геопозиции семье" });
    const button = await findDone();
    expect(button).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(JSON.parse(localStorage.getItem("es.osSetup.r1") ?? "{}")).toEqual({ location: true });
    expect(screen.getByRole("link", { name: "Домой" })).toHaveAttribute("href", "/app");
    await userEvent.click(screen.getByRole("button", { name: "Готово" }));
    expect(await screen.findByRole("heading", { name: consentQuestion })).toBeInTheDocument();
    await act(() => router.navigate("/app/setup"));
    expect(await findDone()).toHaveAttribute("aria-pressed", "true");

    fetchMock.mockResolvedValueOnce(json({ ...ME, id: "r2" }));
    await changeTokenInAnotherTab("other");
    expect(await findDone()).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByRole("button", { name: "Пропустить" }));
    expect(await screen.findByText("HOME")).toBeInTheDocument();
  });
});
