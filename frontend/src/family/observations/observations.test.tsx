import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { recipientFixture } from "@/test/recipient";

import { RecipientLayout } from "../recipient/RecipientLayout";
import { IadlForm } from "./IadlForm";
import { IqcodeForm } from "./IqcodeForm";
import { JournalQuickAdd } from "./JournalQuickAdd";
import { NextStepsPage } from "./NextStepsPage";
import { ObservationsPage } from "./ObservationsPage";

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function renderAt(element: React.ReactNode, path = "/family/r1/observations", pattern = "/family/:rid/observations", withLayout = false) {
  const route = { path: pattern, element };
  const router = createMemoryRouter(
    [
      withLayout ? { element: <RecipientLayout />, children: [route] } : route,
      ...(pattern.endsWith("/next-steps") ? [] : [{ path: "/family/:rid/next-steps", element: <p>NEXT</p> }]),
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
const requests = (endpoint: string, method = "GET") => bodies().filter((r) => new URL(r.url).pathname.endsWith(endpoint) && r.method === method);
const IQCODE = { id: "q1", kind: "iqcode16", respondent: "family", answered_by: "me", answered_by_name: "Нурлан", score: 3, valid: true, flags: [], created_at: "2026-12-01T00:00:00Z" };
const RECIPIENT = { ...recipientFixture, id: "r1", support_level: "independent" };

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("вкладки наблюдений", () => {
  it("перемещает фокус стрелками, Home/End, активирует Enter/пробелом и сохраняет историю URL", async () => {
    fetchMock.mockImplementation(async (request: Request) =>
      json(new URL(request.url).pathname.endsWith("/journal") ? { items: [], counts_30d: {}, next_before: null } : []),
    );
    const router = renderAt(<ObservationsPage />, "/family/r1/observations?from=overview", "/family/:rid/observations", true);
    const user = userEvent.setup();
    const list = screen.getByRole("tablist", { name: "Наблюдения" });
    const iqcode = within(list).getByRole("tab", { name: "Опросник" });
    const iadl = within(list).getByRole("tab", { name: "Повседневные дела" });
    const journal = within(list).getByRole("tab", { name: "Дневник" });
    await user.click(iqcode);
    expect(iqcode).toHaveFocus();
    expect(journal).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{ArrowLeft}");
    expect(journal).toHaveFocus();
    expect(iqcode).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}{ArrowRight}{Enter}");
    expect(iadl).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Повседневные дела" })).toHaveAttribute("id", iadl.getAttribute("aria-controls"));
    expect(router.state.location.search).toBe("?from=overview&tab=iadl");
    await user.keyboard("{End} ");
    expect(screen.getByRole("tabpanel", { name: "Дневник" })).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole("tabpanel", { name: "Дневник" })).toHaveFocus();
    await act(() => router.navigate(-1));
    expect(iadl).toHaveAttribute("aria-selected", "true");
    expect(iadl).toHaveAttribute("tabindex", "0");
    expect(requests("/overview")).toHaveLength(0);
  });

  it("напрямую открывает форму повседневных дел и запрашивает сводку о лекарствах один раз", async () => {
    fetchMock.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/overview")) return json({ medication: { adherence_30d: 0 } });
      if (path.endsWith("/questionnaires")) return json([]);
      return json(RECIPIENT);
    });
    renderAt(<ObservationsPage />, "/family/r1/observations?tab=iadl", "/family/:rid/observations", true);
    expect(screen.getByRole("tab", { name: "Повседневные дела" })).toHaveAttribute("aria-selected", "true");
    expect(requests("/overview")).toHaveLength(0);
    await userEvent.setup().click(screen.getByRole("button", { name: "Заполнить" }));
    const medication = screen.getByRole("group", { name: "Приём лекарств" });
    expect(await within(medication).findByText("Приём лекарств отмечен в 0% случаев за 30 дней")).toBeInTheDocument();
    expect(requests("/overview")).toHaveLength(1);
  });

  it("показывает автора и значение текстом, а по раскрытию — итог и ответы по пунктам", async () => {
    // История в этом сценарии работает без графика, пока профиль отвечавшего загружается.
    fetchMock.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/questionnaires")) return json([{ ...IQCODE, answered_by: "other", answered_by_name: "Айгуль", score: 3.5 }]);
      if (path.endsWith("/q1")) return json({
        ...IQCODE,
        summary: "Заметные изменения, стоит обсудить с врачом",
        notes: [],
        worse: ["Помнит, что произошло недавно"],
        items: [
          { key: "1", text: "Помнит сведения о родных и знакомых", answer: "dk" },
          { key: "2", text: "Помнит, что произошло недавно", answer: 4 },
        ],
      });
      if (path.endsWith("/me")) return new Promise<Response>(() => {});
      return json(RECIPIENT);
    });
    renderAt(<ObservationsPage />);
    const row = await screen.findByRole("button", { name: /Айгуль.*Средний балл 3,50/ });
    await userEvent.setup().click(row);
    expect(await screen.findByText("Заметные изменения, стоит обсудить с врачом")).toBeInTheDocument();
    expect(screen.getByText("Что стало хуже:")).toBeInTheDocument();
    const answers = screen.getByRole("list", { name: "Ответы" });
    expect(within(answers).getByText("Не знаю")).toBeInTheDocument();
    expect(within(answers).getByText("Немного хуже")).toBeInTheDocument();
  });
});

describe("опросник IQCODE (ТЗ 8.15.1)", () => {
  it("инструкция с годом − 10; без «знаю 10 лет» и без всех ответов не отправляется", async () => {
    renderAt(<IqcodeForm rid="r1" name="Апа" onDone={vi.fn()} />);
    expect(screen.getByText(new RegExp(`в ${new Date().getFullYear() - 10} году`))).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Сохранить ответы" }));
    expect(screen.getByText("Опросник заполняет тот, кто знает человека больше 10 лет")).toBeInTheDocument();
    expect(screen.getByText("Ответьте на все пункты — можно выбрать «Не знаю»")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("отправляет 16 ответов: числа 1–5 и «dk»", async () => {
    fetchMock.mockImplementation(async () => json(IQCODE, 201));
    const onDone = vi.fn();
    renderAt(<IqcodeForm rid="r1" name="Апа" onDone={onDone} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Я знаю Апа больше 10 лет" }));
    const groups = screen.getAllByRole("group");
    for (const [i, group] of groups.entries()) {
      await user.click(within(group).getByRole("radio", { name: i < 3 ? "Не знаю" : "Почти не изменилось" }));
    }
    await user.click(screen.getByRole("button", { name: "Сохранить ответы" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("q1"));
    const body = await requests("/questionnaires", "POST")[0]!.clone().json();
    expect(body.knows_10_years).toBe(true);
    expect(body.answers["1"]).toBe("dk");
    expect(body.answers["16"]).toBe(3);
    expect(Object.keys(body.answers)).toHaveLength(16);
  });

  it("даёт исправить четыре ответа «не знаю», если сервер не засчитал результат", async () => {
    fetchMock.mockImplementation(async (request: Request) => {
      if (request.method === "GET") return json(RECIPIENT);
      const { answers } = await request.json();
      return json({ ...IQCODE, valid: Object.values(answers).filter((v) => v === "dk").length === 3 }, 201);
    });
    const onDone = vi.fn();
    renderAt(<IqcodeForm rid="r1" name="Апа" onDone={onDone} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox"));
    const groups = screen.getAllByRole("group");
    for (const [i, group] of groups.entries()) {
      await user.click(within(group).getByRole("radio", { name: i < 4 ? "Не знаю" : "Почти не изменилось" }));
    }
    const save = screen.getByRole("button", { name: "Сохранить ответы" });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Слишком много ответов «не знаю»");
    expect(onDone).not.toHaveBeenCalled();
    expect(save).toBeDisabled();
    await user.click(within(groups[3]!).getByRole("radio", { name: "Немного хуже" }));
    await user.click(save);
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  });
});

describe("форма повседневных дел", () => {
  it("показывает отсутствие данных о лекарствах и не отправляет незаполненную область", async () => {
    fetchMock.mockImplementation(async () => json({ id: "a1" }, 201));
    const onDone = vi.fn();
    renderAt(<IadlForm rid="r1" adherence30={null} onDone={onDone} />);
    const user = userEvent.setup();
    const medication = screen.getByRole("group", { name: "Приём лекарств" });
    expect(within(medication).getByText("Данных о лекарствах из напоминаний пока нет")).toBeInTheDocument();
    const areas = screen.getAllByRole("group");
    for (const group of areas.slice(0, -1)) {
      await user.click(within(group).getByRole("radio", { name: "Не делал(а) и раньше" }));
    }
    const save = screen.getByRole("button", { name: "Сохранить ответы" });
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent("Выберите ответ в каждой области");
    expect(within(areas.at(-1)!).getByRole("radio", { name: "Справляется сам(а)" })).toHaveFocus();
    expect(requests("/questionnaires", "POST")).toHaveLength(0);
    await user.click(within(areas.at(-1)!).getByRole("radio", { name: "Справляется сам(а)" }));
    await user.click(save);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("a1"));
    const body = await requests("/questionnaires", "POST")[0]!.clone().json();
    expect(body).toMatchObject({ kind: "iadl8", answers: { medication: "never", money: "self" } });
    expect(Object.keys(body.answers)).toHaveLength(8);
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

  it("не отправляет пустую дату и сохраняет черновик заметки после быстрой записи", async () => {
    fetchMock.mockImplementation(async () => json({}, 201));
    renderAt(<JournalQuickAdd rid="r1" full />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Добавить с датой и заметкой" }));
    const when = screen.getByLabelText("Когда");
    fireEvent.change(when, { target: { value: "" } });
    await user.type(screen.getByLabelText("Заметка (необязательно)"), "  Утром  ");
    const save = screen.getByRole("button", { name: "Сохранить запись" });
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent("Укажите дату и время");
    expect(when).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "+ Падение" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Записано: Падение");
    expect(screen.getByLabelText("Заметка (необязательно)")).toHaveValue("  Утром  ");
    const occurredAt = "2026-11-30T08:00";
    fireEvent.change(when, { target: { value: occurredAt } });
    await user.click(save);
    await waitFor(() => expect(requests("/journal", "POST")).toHaveLength(2));
    expect(await requests("/journal", "POST")[1]!.clone().json()).toEqual({
      kind: "other", note: "Утром", occurred_at: new Date(occurredAt).toISOString(),
    });
  });

  it("фильтрует записи по типу и показывает общие счётчики", async () => {
    const entries = [
      { id: "j1", kind: "fall", note: "Возле дома", can_delete: true, occurred_at: "2026-12-01T00:00:00Z" },
      { id: "j2", kind: "other", note: "Другая запись", can_delete: false, occurred_at: "2026-12-01T01:00:00Z" },
    ];
    fetchMock.mockImplementation(async (request: Request) => {
      const kind = new URL(request.url).searchParams.get("kind");
      return json({ items: kind ? entries.filter((e) => e.kind === kind) : entries, counts_30d: { fall: 2, other: 1 }, next_before: null });
    });
    renderAt(<ObservationsPage />, "/family/r1/observations?tab=journal");
    expect(await screen.findByText("Другая запись")).toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByRole("combobox", { name: "Показать" }), "fall");
    expect(await screen.findByText("Возле дома")).toBeInTheDocument();
    expect(screen.queryByText("Другая запись")).not.toBeInTheDocument();
    const counts = screen.getByRole("region", { name: "За 30 дней" });
    expect(within(counts).getByText("Другое")).toBeInTheDocument();
    expect(within(counts).getByText("2")).toBeInTheDocument();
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
const IADL = [{ id: "a1", kind: "iadl8", respondent: "family", answered_by: null, answered_by_name: null, score: 5, valid: true, flags: ["iadl_loss:money", "iadl_loss:medication"], created_at: "2026-11-30T10:00:00Z" }];

describe("«Что делать дальше» (ТЗ 8.24.3–8.24.4)", () => {
  it("«Срочно сегодня» — красный блок, причины, «Состояние вернулось к обычному», подсказка про «С поддержкой», маршрут", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockImplementation(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/signals")) return json(SIGNALS);
      if (url.pathname.endsWith("/questionnaires")) return json(IADL);
      if (url.pathname.endsWith("/acute/resolve")) return json({ ...SIGNALS, level: "visit", title: "Рекомендуем визит к врачу", acute_since: null, acute_window_until: null });
      return json(RECIPIENT);
    });
    renderAt(<NextStepsPage />, "/family/r1/next-steps", "/family/:rid/next-steps");
    const urgent = await screen.findByRole("region", { name: "Срочно сегодня" });
    expect(urgent).toHaveClass("bg-danger");
    expect(within(urgent).getByRole("link", { name: "103" })).toHaveAttribute("href", "tel:103");
    expect(screen.getByText("Дневник: заблудился(ась)")).toBeInTheDocument();
    expect(screen.getByText("Отмечено внезапное ухудшение").nextElementSibling).toHaveAttribute("datetime", SIGNALS.acute_since);
    expect(screen.getByRole("heading", { name: "Куда идти" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Чего не делать" })).toBeInTheDocument();
    expect(await screen.findByText(/стоит перейти в режим «С поддержкой»/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Состояние вернулось к обычному" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(await screen.findByRole("heading", { name: "Рекомендуем визит к врачу" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Срочно сегодня" })).not.toBeInTheDocument();
  });

  it("если срочное состояние — единственная причина, показывает его дату и позволяет отменить или повторить подтверждение", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    fetchMock.mockImplementation(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/signals")) return json({ ...SIGNALS, sources: [] });
      if (path.endsWith("/acute/resolve")) return requests("/acute/resolve", "POST").length === 1
        ? json({ code: "UNAVAILABLE" }, 503)
        : json({ ...SIGNALS, level: "watch", title: "Наблюдаем", sources: [], acute_since: null, acute_window_until: null });
      return json({ ...RECIPIENT, support_level: "supported" });
    });
    renderAt(<NextStepsPage />, "/family/r1/next-steps", "/family/:rid/next-steps");
    const button = await screen.findByRole("button", { name: "Состояние вернулось к обычному" });
    expect(screen.queryByText("Сигналы пока не отмечены.")).not.toBeInTheDocument();
    expect(screen.getByText("Отмечено внезапное ухудшение")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(button);
    expect(confirm).toHaveBeenCalledOnce();
    expect(requests("/acute/resolve", "POST")).toHaveLength(0);
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось завершить период острого состояния");
    expect(screen.getByRole("region", { name: "Срочно сегодня" })).toBeInTheDocument();
    await user.click(button);
    expect(await screen.findByRole("heading", { name: "Наблюдаем" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Состояние вернулось к обычному" })).not.toBeInTheDocument();
  });

  it("при несрочном уровне сохраняет завершение активного окна и грузит Markdown на кыргызском", async () => {
    await i18n.changeLanguage("ky");
    fetchMock.mockImplementation(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/signals")) {
        expect(url.searchParams.get("lang")).toBe("ky");
        return json({ ...SIGNALS, level: "discuss", title: "Дарыгер менен талкуулаңыз", sources: [], acute_since: null });
      }
      return json({ ...RECIPIENT, support_level: "supported" });
    });
    renderAt(<NextStepsPage />, "/family/r1/next-steps", "/family/:rid/next-steps");
    expect((await screen.findByRole("heading", { name: "Дарыгер менен талкуулаңыз" })).parentElement).not.toHaveClass("bg-danger");
    expect(screen.getByRole("heading", { name: "Кайда баруу керек" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Абал кадимкидей болду" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "103" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Жөндөөлөрдү ачуу" })).not.toBeInTheDocument();
    expect(requests("/questionnaires")).toHaveLength(0);
  });
});
