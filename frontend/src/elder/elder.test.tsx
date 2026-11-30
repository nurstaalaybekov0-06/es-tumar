import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deviceAuthMiddleware } from "@/api/client";
import { i18n } from "@/i18n";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { ElderShell } from "./ElderShell";
import { PairPage } from "./PairPage";
import { RequireDevice } from "./RequireDevice";

const ME = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: null, home_lat: null, home_lng: null, support_level: "independent", wears_glasses: false,
  hearing_aid: false, show_results_to_elder: false, checkin_enabled: false, checkin_deadline: "11:00:00",
  checked_in_today: false, fall_detection_enabled: false, consent_given: true, test_due: false,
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
              { path: "consent", element: <p>CONSENT</p> },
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

const fetchMock = vi.fn();
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("оболочка пожилого: токен и 401 (ТЗ 5.2, задача 2.7)", () => {
  it("без токена любой /app/* ведёт на /app/pair", async () => {
    const router = renderAt("/app");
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

  it("с токеном и согласием открывается главный; без согласия — экран согласия", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockImplementation(async () => json({ ...ME, consent_given: false }));
    const router = renderAt("/app");
    expect(await screen.findByText("CONSENT")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app/consent");
  });

  it("401 от API телефона: токен стёрт, переход на /app/pair", async () => {
    localStorage.setItem(DEVICE_TOKEN_KEY, "tok");
    fetchMock.mockImplementation(async () => json(ME));
    const router = renderAt("/app");
    expect(await screen.findByText("HOME")).toBeInTheDocument();
    expect((fetchMock.mock.calls[0]?.[0] as Request).headers.get("X-Device-Token")).toBe("tok");
    await act(async () => {
      await deviceAuthMiddleware.onResponse?.({
        request: (fetchMock.mock.calls[0]?.[0] as Request) ?? new Request(`${window.location.origin}/api/device/me`),
        response: new Response("{}", { status: 401 }),
      } as never);
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/pair"));
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBeNull();
  });
});
