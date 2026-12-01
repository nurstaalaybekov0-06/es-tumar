import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";
import clockInput from "@/test/fixtures/clock-input.json";
import clockScore from "@/test/fixtures/clock-score.json";

import { AlertsPage } from "./AlertsPage";
import { ClockTestPage } from "./ClockTestPage";
import { GamesPage } from "./GamesPage";
import { TestsPage } from "./TestsPage";

vi.mock("./GameChart", () => ({
  default: ({ points }: { points: unknown }) => <div data-testid="chart">{JSON.stringify(points)}</div>,
}));

const base = "/api/recipients/r1";
const excluded = { assisted: true, excluded_from_index: true, excluded_reason: "acute" } as const;
const clock: Schemas["ClockTestListItem"] = {
  id: "c1", created_at: "2026-11-28T05:00:00Z", total: 6, contour: 2, numbers: 3, hands: 1,
  level: "concern", thumbnail: null, context: excluded,
};

function game(day: number, fields: Partial<Schemas["GameOut"]> = {}): Schemas["GameOut"] {
  const localDay = new Date(Date.UTC(2026, 10, day)).toISOString().slice(0, 10);
  return {
    id: `g${day}`, game: "sequence", local_day: localDay, started_at: `${localDay}T04:00:00Z`, finished_at: `${localDay}T04:05:00Z`,
    counts_for_index: true, context: null, metrics: { span: 5 }, ...fields,
  };
}

function show(page: string, handle: (url: URL, request: Request) => Response | Promise<Response>) {
  const fetcher = vi.fn(async (request: Request) => handle(new URL(request.url), request));
  vi.stubGlobal("fetch", fetcher);
  const router = createMemoryRouter([
    { path: "/family/:rid/tests", element: <TestsPage /> },
    { path: "/family/:rid/tests/clock/:id", element: <ClockTestPage /> },
    { path: "/family/:rid/games", element: <GamesPage /> },
    { path: "/family/:rid/alerts", element: <AlertsPage /> },
  ], { initialEntries: [`/family/r1/${page}`] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return { fetcher, router };
}

beforeEach(async () => { await i18n.changeLanguage("ru"); });
afterEach(() => vi.unstubAllGlobals());

describe("результаты проверок", () => {
  it("вкладки доступны с клавиатуры и грузят только выбранную проверку", async () => {
    const { fetcher, router } = show("tests?from=overview", (url) => {
      if (url.pathname === `${base}/clock-tests`) return Response.json([clock]);
      switch (url.searchParams.get("game")) {
        case "orientation": return Response.json([game(15, { game: "orientation", context: excluded, metrics: { score: 4, wrong: ["weekday"] } })]);
        case "recall": return Response.json([game(15, { game: "recall", metrics: { hits: 2 } })]);
        default: throw new Error(`Unexpected request: ${url}`);
      }
    });
    const user = userEvent.setup();
    const clockTab = screen.getByRole("tab", { name: "Часы" });
    const orientation = screen.getByRole("tab", { name: "Ориентация" });
    const recall = screen.getByRole("tab", { name: "Запоминание" });
    const clockLink = await screen.findByRole("link", { name: /6 из 10/ });
    expect(clockLink).toHaveAttribute("href", "/family/r1/tests/clock/c1");
    expect(clockLink).toHaveClass("bg-sage");
    expect(within(clockLink).getByText("6 из 10")).not.toHaveClass("bg-level-notable-bg");
    expect(clockLink).toHaveTextContent("проходил(а) с помощью · во время острого состояния — не учтено");

    await user.tab();
    expect(clockTab).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(recall).toHaveFocus();
    await user.keyboard("{Home}{ArrowRight}");
    expect(orientation).toHaveFocus();
    expect(clockTab).toHaveAttribute("aria-selected", "true");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await user.keyboard("{Enter}");
    const panel = screen.getByRole("tabpanel", { name: "Ориентация" });
    expect(orientation).toHaveAttribute("aria-controls", panel.id);
    expect(await within(panel).findByText("4 из 5")).toBeInTheDocument();
    expect(within(panel).getByText("Ошибки: день недели")).toBeInTheDocument();
    expect(within(panel).getByRole("listitem")).toHaveClass("text-ink-muted");
    expect(router.state.location.search).toBe("?from=overview&tab=orientation");

    await user.keyboard("{End} ");
    expect(await screen.findByText("Вспомнил(а) 2 из 3")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("детали часов показывают слои, повтор и историю, сохраняя серый цвет исключённого результата", async () => {
    show("tests/clock/c1", (url) => {
      if (url.pathname === "/api/clock-tests/c1") return Response.json({ ...clockScore, id: clock.id, created_at: clock.created_at, total: 6, raw: clockInput, context: excluded });
      if (url.pathname === `${base}/clock-tests`) return Response.json([clock, { ...clock, id: "c0", total: 8, context: null }]);
      throw new Error(`Unexpected request: ${url}`);
    });
    const user = userEvent.setup();
    const score = await screen.findByRole("heading", { name: "6 из 10", level: 1 });
    expect(within(score).getByText("6 из 10")).toHaveClass("text-ink-muted");
    expect(screen.getByRole("slider", { name: /Шкала времени/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeEnabled();
    const layer = screen.getByRole("button", { name: "Места цифр" });
    await user.click(layer);
    expect(layer).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("rowheader", { name: "Долгие паузы" })).toBeInTheDocument();
    expect(await screen.findByTestId("chart")).toHaveTextContent('"excluded":6');
    expect(screen.getByRole("link", { name: /8 из 10/ })).toHaveAttribute("href", "/family/r1/tests/clock/c0");
  });
});

describe("игры", () => {
  it("одним запросом загружает историю игр и отмечает контекст без включения исключённых в график", async () => {
    const results = [
      game(20, { context: excluded, metrics: { span: 9 } }),
      game(19, { counts_for_index: false, metrics: { span: 8 } }),
      ...Array.from({ length: 7 }, (_, i) => game(12 - i)),
      game(20, { id: "p20", game: "pairs", context: excluded, metrics: { efficiency: 0.52 } }),
    ];
    const { fetcher } = show("games", (url) => {
      expect(url.pathname).toBe(`${base}/games`);
      expect(url.searchParams.get("days")).toBe("365");
      return Response.json(results);
    });
    const sequence = within(await screen.findByRole("region", { name: /Повтори порядок/ }));
    const chart = await sequence.findByTestId("chart");
    expect(chart).toHaveTextContent('"value":5');
    expect(chart).not.toHaveTextContent(/"value":[89]/);
    expect(sequence.getByText(/Полоса — оценка личной нормы/)).toBeInTheDocument();
    expect(sequence.getByRole("row", { name: /во время острого состояния/ })).toHaveClass("text-ink-muted");
    expect(sequence.getByRole("row", { name: /19 ноября не учтено/ })).toHaveClass("text-ink-muted");
    const pairs = within(screen.getByRole("region", { name: /Найди пару/ }));
    expect(pairs.getByText("Пока нет результатов для графика")).toBeInTheDocument();
    expect(pairs.queryByTestId("chart")).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

const alert: Schemas["AlertOut"] = {
  id: "a1", kind: "decline", severity: "critical", created_at: "2026-11-28T05:00:00Z", acknowledged_at: null,
  acknowledged_by: null, payload: {}, text: "Изменились результаты занятий",
};

describe("лента тревог", () => {
  it("передаёт курсор и фильтр, оставляет загруженные строки при сбое следующей страницы", async () => {
    let failNext = true;
    const cursor = "2026-11-28T05:00:00+00:00|a1";
    const { fetcher } = show("alerts", (url) => {
      expect(url.pathname).toBe(`${base}/alerts`);
      if (url.searchParams.get("kind") === "fall") return Response.json({ items: [], next_before: null });
      if (!url.searchParams.has("before")) return Response.json({ items: [alert], next_before: cursor });
      expect(url.searchParams.get("before")).toBe(cursor);
      return failNext ? Response.json({}, { status: 503 }) : Response.json({ items: [{ ...alert, id: "a2", kind: "fall", text: null }], next_before: null });
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Показать ещё" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить следующие тревоги");
    expect(screen.getByText("Изменились результаты занятий")).toBeInTheDocument();
    failNext = false;
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("button", { name: "Понятно — Возможное падение" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Показать ещё" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Тип" }), "fall");
    expect(await screen.findByText("Тревог нет")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("«Понятно» показывается сразу, откатывается при ошибке и сохраняется после повтора без запроса ленты", async () => {
    let finish: (response: Response) => void = () => undefined;
    const { fetcher } = show("alerts", (url, request) => {
      if (url.pathname === `${base}/alerts`) return Response.json({ items: [alert], next_before: null });
      expect(request.method).toBe("POST");
      expect(url.pathname).toBe("/api/alerts/a1/ack");
      return new Promise((resolve) => { finish = resolve; });
    });
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Понятно — Снижение показателей" });
    expect(button.closest("li")).not.toContainHTML("bg-danger");
    await user.click(button);
    expect(await screen.findByText(/Отмечено «Понятно»/)).toBeInTheDocument();
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    expect(fetcher).toHaveBeenCalledTimes(2);
    finish(Response.json({}, { status: 503 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось подтвердить тревогу");
    expect(screen.queryByText(/Отмечено «Понятно»/)).not.toBeInTheDocument();
    expect(button).toHaveAttribute("aria-disabled", "false");

    await user.click(button);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    finish(Response.json({ ...alert, acknowledged_at: "2026-11-28T10:00:00Z", acknowledged_by: "u1" }));
    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(screen.getByText(/Отмечено «Понятно»/)).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
