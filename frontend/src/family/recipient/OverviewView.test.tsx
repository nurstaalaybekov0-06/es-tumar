import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";

import { OverviewView } from "./OverviewView";

vi.mock("./IndexChart", () => ({ default: () => <div data-testid="index-chart" /> }));

type Overview = Schemas["OverviewOut"];

function overview(over: Partial<Overview> = {}, index: Partial<Overview["index"]> = {}): Overview {
  return {
    recipient: {
      id: "r1", display_name: "Апа", full_name: "Бурул Демо", support_level: "independent", role: "owner",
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
    expect(document.querySelector(".bg-danger")).toBeNull();
    expect(screen.getByText("заметно ниже")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ежемесячная проверка/ })).toHaveAttribute("href", "/family/r1/tests/clock/c1");
  });

  it("норма не собрана — «осталось N занятий»", () => {
    show(overview({}, { baseline_ready: false, value: null, label: null, sessions_to_baseline: 4, points: [] }));
    expect(screen.getByText("Собираем личную норму: осталось 4 занятий")).toBeInTheDocument();
    expect(screen.queryByTestId("index-value")).not.toBeInTheDocument();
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
    show(data);
    const signals = screen.getByRole("region", { name: "Сигналы" });
    expect(signals.querySelector(".bg-danger")).not.toBeNull();
  });
});
