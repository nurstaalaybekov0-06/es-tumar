import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import { IqcodeForm } from "./IqcodeForm";
import { JournalQuickAdd } from "./JournalQuickAdd";
import { NextStepsPage } from "./NextStepsPage";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function renderAt(element: React.ReactNode, path = "/family/r1/observations", pattern = "/family/:rid/observations") {
  const router = createMemoryRouter(
    [
      { path: pattern, element },
      { path: "/family/:rid/next-steps", element: <p>NEXT</p> },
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

const bodies = () => fetchMock.mock.calls.map(([r]) => r as Request);

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("опросник IQCODE (ТЗ 8.15.1)", () => {
  it("инструкция с годом − 10; без «знаю 10 лет» и без всех ответов не отправляется", async () => {
    renderAt(<IqcodeForm rid="r1" name="Апа" onDone={vi.fn()} />);
    expect(screen.getByText(new RegExp(`в ${new Date().getFullYear() - 10} году`))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Сохранить ответы" }));
    expect(screen.getByText("Опросник заполняет тот, кто знает человека больше 10 лет")).toBeInTheDocument();
    expect(screen.getByText("Ответьте на все пункты — можно выбрать «Не знаю»")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("отправляет 16 ответов: числа 1–5 и «dk»", async () => {
    fetchMock.mockImplementation(async () => json({ id: "q1", kind: "iqcode16", respondent: "family", answered_by: null, answered_by_name: null, score: 3, valid: true, flags: [], created_at: "2026-12-01T00:00:00Z" }, 201));
    const onDone = vi.fn();
    renderAt(<IqcodeForm rid="r1" name="Апа" onDone={onDone} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Я знаю Апа больше 10 лет" }));
    const groups = screen.getAllByRole("group");
    for (const [i, group] of groups.entries()) {
      await user.click(within(group).getByRole("radio", { name: i === 0 ? "Не знаю" : "Почти не изменилось" }));
    }
    await user.click(screen.getByRole("button", { name: "Сохранить ответы" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("q1"));
    const body = await bodies()[0]!.clone().json();
    expect(body.knows_10_years).toBe(true);
    expect(body.answers["1"]).toBe("dk");
    expect(body.answers["16"]).toBe(3);
    expect(Object.keys(body.answers)).toHaveLength(16);
  });
});

describe("быстрые кнопки дневника (ТЗ 8.15.3)", () => {
  it("одно нажатие — запись; «Внезапная спутанность» ведёт в «Что делать дальше»", async () => {
    fetchMock.mockImplementation(async () => json({}, 201));
    const router = renderAt(<JournalQuickAdd rid="r1" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "+ Повторяет одни и те же вопросы" }));
    expect(await screen.findByText("Записано: Повторяет одни и те же вопросы")).toBeInTheDocument();
    expect(await bodies()[0]!.clone().json()).toEqual({ kind: "repeats_questions" });
    await user.click(screen.getByRole("button", { name: /\+ Внезапная спутанность/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/family/r1/next-steps"));
  });
});

const SIGNALS = {
  level: "urgent", title: "Срочно сегодня", text: "Внезапное ухудшение — повод обратиться к врачу сегодня.", computed_at: null,
  acute_since: "2026-12-01T03:00:00Z", acute_window_until: "2026-12-15",
  sources: [
    { key: "tests", status: "ok", title: "Тесты", reasons: [] },
    { key: "observations", status: "warn", title: "Наблюдения семьи", reasons: [{ code: "journal_got_lost", date: "2026-11-28", strong: false, text: "Дневник: заблудился(ась)" }] },
    { key: "daily_life", status: "ok", title: "Быт", reasons: [] },
    { key: "mood", status: "ok", title: "Настроение", reasons: [] },
  ],
};
const RECIPIENT = { id: "r1", display_name: "Апа", full_name: "Бурул", support_level: "independent", role: "owner" };
const IADL = [{ id: "a1", kind: "iadl8", respondent: "family", answered_by: null, answered_by_name: null, score: 5, valid: true, flags: ["iadl_loss:money", "iadl_loss:medication"], created_at: "2026-11-30T10:00:00Z" }];

describe("«Что делать дальше» (ТЗ 8.24.3–8.24.4)", () => {
  it("«Срочно сегодня» — красный блок, причины, «Состояние вернулось к обычному», подсказка про «С поддержкой», маршрут", async () => {
    fetchMock.mockImplementation(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/signals")) return json(SIGNALS);
      if (url.pathname.endsWith("/questionnaires")) return json(IADL);
      if (url.pathname.endsWith("/acute/resolve")) return json({ ...SIGNALS, level: "visit", title: "Рекомендуем визит к врачу", acute_window_until: null });
      return json(RECIPIENT);
    });
    renderAt(<NextStepsPage />, "/family/r1/next-steps", "/family/:rid/next-steps");
    const urgent = await screen.findByRole("region", { name: "Срочно сегодня" });
    expect(urgent).toHaveClass("bg-danger");
    expect(within(urgent).getByRole("link", { name: "103" })).toHaveAttribute("href", "tel:103");
    expect(screen.getByText("Дневник: заблудился(ась)")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Куда идти" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Чего не делать" })).toBeInTheDocument();
    expect(await screen.findByText(/стоит перейти в режим «С поддержкой»/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Состояние вернулось к обычному" }));
    expect(await screen.findByRole("heading", { name: "Рекомендуем визит к врачу" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Срочно сегодня" })).not.toBeInTheDocument();
  });
});
