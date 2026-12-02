import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";

import { OverviewView } from "./OverviewView";
import { OverviewPage } from "./OverviewPage";
import { RecipientLayout } from "./RecipientLayout";

vi.mock("./IndexChart", () => ({ default: () => <div data-testid="index-chart" /> }));

type Overview = Schemas["OverviewOut"];

function overview(over: Partial<Overview> = {}, index: Partial<Overview["index"]> = {}): Overview {
  return {
    recipient: {
      id: "r1", display_name: "Апа", full_name: "Бурул Демо", timezone: "Asia/Bishkek", support_level: "independent", role: "owner",
      last_seen_at: new Date(Date.now() - 12 * 60_000).toISOString(), active_devices: 1, last_location_at: null,
      checkin_enabled: true, last_checkin_at: null, checked_in_today: false,
    },
    signals: {
      level: "visit", title: "Рекомендуем визит к врачу", text: "Запишитесь к семейному врачу.", computed_at: null,
      acute_since: null, acute_window_until: null,
      sources: [
        { key: "tests", status: "warn", title: "Тесты", reasons: [{ code: "decline", date: "2026-11-28", strong: false, text: "Результаты занятий ниже личной нормы" }] },
        { key: "observations", status: "warn", title: "Наблюдения семьи", reasons: [] },
        { key: "daily_life", status: "ok", title: "Быт", reasons: [] },
        { key: "mood", status: "na", title: "Настроение", reasons: [] },
      ],
    },
    unread_alerts: [],
    index: {
      calculated: true, baseline_ready: true, sessions_to_baseline: 0, value: 82, label: "orange", trend: -15.4,
      domains: [{ key: "memory", z: -2.1, label: "notably_below" }, { key: "speed", z: -0.9, label: "slightly_below" }],
      points: [{ day: "2026-11-29", value: 84, label: "orange", baseline_ready: true, domains: [] }, { day: "2026-11-30", value: 82, label: "orange", baseline_ready: true, domains: [] }],
      checks: [{ day: "2026-11-28", clock_test_id: "c1", total: 6 }],
      support_level_changed_at: null,
      ...index,
    },
    medication: { today: [], adherence_7d: 71, adherence_30d: 74 },
    last_clock_test: { id: "c1", created_at: "2026-11-28T05:00:00Z", total: 6, level: "concern", thumbnail: null },
    next_check_in_days: 26,
    test_requested_at: null,
    observations: { last_iqcode: { id: "q1", created_at: "2026-11-29T13:00:00Z", score: 3.44, valid: true, flags: ["iqcode_threshold"] }, next_questionnaire_in_days: 89, journal_counts_30d: {} },
    recent_alerts: [],
    ...over,
  };
}

function show(data: Overview) {
  const router = createMemoryRouter([{ path: "/family/:rid", element: <OverviewView data={data} rid="r1" /> }], { initialEntries: ["/family/r1"] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-02T06:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("обзор кабинета (ТЗ 6.1, задача 3.10)", () => {
  it("карточка «Сигналы» — первая и ведёт в «Что делать дальше»", async () => {
    show(overview());
    const signals = screen.getByRole("region", { name: "Сигналы" });
    expect(within(signals).getByTestId("signal-level")).toHaveTextContent("Рекомендуем визит к врачу");
    expect(within(signals).getByText("Результаты занятий ниже личной нормы")).toBeInTheDocument();
    expect(within(signals).getByRole("link", { name: "Что делать дальше" })).toHaveAttribute("href", "/family/r1/next-steps");
    const regions = screen.getAllByRole("region");
    expect(regions[0]).toBe(signals);
    expect(await screen.findByTestId("index-chart")).toBeInTheDocument();
  });

  it("индекс с трендом за 4 недели и оранжевой меткой, без красного", () => {
    show(overview());
    expect(screen.getByTestId("index-value")).toHaveTextContent("82");
    expect(screen.getByTestId("index-value")).toHaveClass("bg-level-notable-bg");
    expect(screen.getByText("на 15 ниже, чем 4 недели назад")).toBeInTheDocument();
    expect(document.querySelector(".bg-danger, .bg-danger-hover")).toBeNull();
    expect(screen.getByText("заметно ниже")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ежемесячная проверка/ })).toHaveAttribute("href", "/family/r1/tests/clock/c1");
  });

  it("норма не собрана — «осталось N занятий»", () => {
    show(overview({}, { baseline_ready: false, value: null, label: null, sessions_to_baseline: 4, points: [] }));
    expect(screen.getByText("Собираем личную норму: осталось 4 занятий")).toBeInTheDocument();
    expect(screen.queryByTestId("index-value")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ежемесячная проверка/ })).toHaveAttribute("href", "/family/r1/tests/clock/c1");
  });

  it("«Под присмотром» — индекс не рассчитывается, наблюдения выше", () => {
    const data = overview({ next_check_in_days: null });
    data.recipient.support_level = "supervised";
    show(data);
    expect(screen.getByText("Индекс не рассчитывается в режиме «Под присмотром»")).toBeInTheDocument();
    expect(screen.queryByTestId("index-value")).not.toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf("Наблюдения семьи")).toBeLessThan(headings.indexOf("Индекс «Эс»"));
  });

  it("«Срочно сегодня» — единственный красный блок", () => {
    const data = overview();
    data.signals = { ...data.signals, level: "urgent", title: "Срочно сегодня" };
    data.unread_alerts = [{
      id: "a1", kind: "decline", severity: "warning", created_at: "2026-11-29T09:00:00Z",
      acknowledged_at: null, acknowledged_by: null, payload: {}, text: null,
    }];
    show(data);
    const signals = screen.getByRole("region", { name: "Сигналы" });
    expect(screen.getAllByRole("region")[0]).toBe(signals);
    expect(signals.querySelector(".bg-danger-hover")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Новые тревоги" }).querySelector(".bg-danger, .bg-danger-hover")).toBeNull();
  });

  it("«Отметить вручную» — только у наступивших неотмеченных лекарств; после отметки — «принято»", async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    let today: Overview["medication"]["today"] = [
      { id: "e1", title: "Утренние таблетки", scheduled_for: at(-40), status: "missed" },
      { id: "e2", title: "Обеденные", scheduled_for: at(-10), status: "confirmed" },
      { id: "e3", title: "Вечерние", scheduled_for: at(180), status: "pending" },
    ];
    const fetcher = vi.fn(async (request: Request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/reminder-events/e1/confirm") {
        today = today.map((e) => (e.id === "e1" ? { ...e, status: "confirmed" } : e));
        return Response.json({
          id: "e1", reminder_id: "m1", kind: "medication", title: "Утренние таблетки", scheduled_for: at(-40), status: "confirmed",
          notified_at: null, snoozed_until: null, confirmed_at: at(0), confirmed_by: "family", escalated_at: null, late: false,
        });
      }
      if (pathname === "/api/recipients/r1/overview") return Response.json(overview({ medication: { today, adherence_7d: 71, adherence_30d: 74 } }));
      throw new Error(`Unexpected request: ${pathname}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const router = createMemoryRouter([{ path: "/family/:rid", element: <RecipientLayout />, children: [{ index: true, element: <OverviewPage /> }] }], { initialEntries: ["/family/r1"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);

    const meds = await screen.findByRole("region", { name: "Лекарства сегодня" });
    const buttons = within(meds).getAllByRole("button", { name: /^Отметить вручную/ });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(/Утренние таблетки$/);
    expect(within(meds).getByRole("link", { name: "Все напоминания" })).toHaveAttribute("href", "/family/r1/reminders");
    await userEvent.setup().click(buttons[0]!);
    await waitFor(() => expect(within(meds).queryByRole("button", { name: /^Отметить вручную/ })).not.toBeInTheDocument());
    expect(within(meds).getAllByText("принято")).toHaveLength(2);
    expect(fetcher.mock.calls.filter(([r]) => new URL((r as Request).url).pathname === "/api/reminder-events/e1/confirm")).toHaveLength(1);
  });

  it("«Под присмотром» — лекарства с «Отметить вручную» на первом экране, выше «Сигналов»", () => {
    const data = overview({
      next_check_in_days: null,
      medication: { today: [{ id: "e1", title: "Утренние таблетки", scheduled_for: new Date(Date.now() - 5 * 60_000).toISOString(), status: "notified" }], adherence_7d: null, adherence_30d: null },
    });
    data.recipient.support_level = "supervised";
    show(data);
    const regions = screen.getAllByRole("region");
    expect(regions[0]).toBe(screen.getByRole("region", { name: "Лекарства сегодня" }));
    expect(regions[1]).toBe(screen.getByRole("region", { name: "Сигналы" }));
    expect(within(regions[0]!).getByRole("button", { name: /^Отметить вручную/ })).toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "Лекарства сегодня" })).toHaveLength(1);
  });

  it("показывает время близкого и открывает ручную отметку ровно за час без перехода на страницу заново", () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date("2026-12-02T06:00:59Z") });
    const data = overview({
      medication: {
        today: [{ id: "e1", title: "Таблетки", scheduled_for: "2026-12-02T07:01:00Z", status: "pending" }],
        adherence_7d: null,
        adherence_30d: null,
      },
    });
    data.recipient.timezone = "Asia/Kolkata";
    show(data);
    const meds = within(screen.getByRole("region", { name: "Лекарства сегодня" }));
    expect(meds.getByText("12:31 — Таблетки")).toBeInTheDocument();
    expect(meds.queryByRole("button", { name: /^Отметить вручную/ })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(meds.getByRole("button", { name: "Отметить вручную: 12:31, Таблетки" })).toBeInTheDocument();
  });

  it("«Написать сообщение на экран» — прямо на обзоре (ТЗ 6.1, 8.18.1)", async () => {
    const append = vi.spyOn(FormData.prototype, "append");
    const fetcher = vi.fn(async (request: Request) => {
      if (new URL(request.url).pathname === "/api/recipients/r1/messages" && request.method === "POST") return Response.json({ id: "n1" }, { status: 201 });
      return Response.json([]);
    });
    vi.stubGlobal("fetch", fetcher);
    show(overview());
    const card = screen.getByRole("region", { name: "Сообщение на экран" });
    expect(within(card).getByRole("link", { name: "Все сообщения" })).toHaveAttribute("href", "/family/r1/messages");
    expect(within(card).queryByRole("button", { name: "Записать" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(within(card).getByRole("textbox", { name: "Сообщение" }), "Айпери придёт в 15:00");
    await user.click(within(card).getByRole("button", { name: "Отправить на экран" }));
    expect(await within(card).findByText("Сообщение на экране")).toBeInTheDocument();
    expect(append.mock.calls.map(([name, value]) => [name, value])).toEqual([["kind", "day_note"], ["text", "Айпери придёт в 15:00"]]);
    append.mockRestore();
  });

  it("обзор загружает имя из общего ответа, а просьбу можно повторить после сбоя", async () => {
    let shouldFail = true;
    const fetcher = vi.fn(async (request: Request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/recipients/r1/overview") return Response.json(overview());
      if (pathname === "/api/recipients/r1/request-test") {
        return shouldFail ? Response.json({}, { status: 503 }) : Response.json({ test_requested_at: "2026-11-30T15:00:00Z" });
      }
      throw new Error(`Unexpected request: ${pathname}`);
    });
    vi.stubGlobal("fetch", fetcher);
    const router = createMemoryRouter([{ path: "/family/:rid", element: <RecipientLayout />, children: [{ index: true, element: <OverviewPage /> }] }], { initialEntries: ["/family/r1"] });
    render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);

    expect(await screen.findByText("Апа")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const user = userEvent.setup();
    const request = screen.getByRole("button", { name: "Попросить пройти тест" });
    await user.click(request);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось отправить просьбу");
    shouldFail = false;
    await user.click(request);
    expect(await screen.findByText("Попросили пройти тест")).toHaveAttribute("role", "status");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
