import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";

import { CheckFlow } from "./CheckPage";
import { PracticeFlow } from "./PracticePage";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", async (importOriginal) => ({ ...(await importOriginal<object>()), api: { POST: post } }));
vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));
// Игры, часы, запоминание и ориентация проверены в своих тестах (3.6, 3.7, 2.x) — здесь только порядок шагов и отправки.
vi.mock("../games/GameRunner", () => ({
  GameRunner: ({ game, onFinish }: { game: string; onFinish: (r: unknown) => void }) => (
    <button type="button" onClick={() => onFinish({ metrics: { game }, startedAt: new Date(), finishedAt: new Date() })}>
      {`игра ${game}`}
    </button>
  ),
}));
vi.mock("@/features/clock/ClockTestFlow", () => ({
  ClockTestFlow: ({ onComplete }: { onComplete: (input: object) => void }) => (
    <button type="button" onClick={() => onComplete({ strokes: [] })}>часы</button>
  ),
}));
vi.mock("../check/RecallGame", () => ({
  RecallMemorize: ({ onDone }: { onDone: () => void }) => <button type="button" onClick={onDone}>запомнил</button>,
  RecallChoose: ({ onDone }: { onDone: (m: object) => void }) => (
    <button type="button" onClick={() => onDone({ hits: 2, duration_ms: 4000 })}>вспомнил</button>
  ),
}));
vi.mock("../check/OrientationTest", () => ({
  OrientationTest: ({ onDone }: { onDone: (m: object) => void }) => (
    <button type="button" onClick={() => onDone({ score: 5, wrong: [], answer_ms: [1, 1, 1, 1, 1] })}>ориентация</button>
  ),
}));

const ME: Schemas["DeviceMe"] = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: null, home_lat: null, home_lng: null, support_level: "independent",
  wears_glasses: false, hearing_aid: false, show_results_to_elder: false, checkin_enabled: false,
  checkin_deadline: "11:00:00", checked_in_today: false, fall_detection_enabled: false, consent_given: true,
  test_due: true, practiced_today: false, screenings_done: 0,
};

const ok = (data: unknown = {}) => ({ data, error: undefined, response: new Response(null, { status: 201 }) });
const fail = (status: number) => ({ data: undefined, error: { code: "X", message: "x" }, response: new Response(null, { status }) });
let clockReply: () => unknown = () => ok();

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  clockReply = () => ok();
  post.mockReset();
  post.mockImplementation(async (path: string) => {
    if (path === "/api/device/sessions") return ok({ session_id: "s1", excluded_from_index: false, excluded_reason: null });
    if (path === "/api/device/clock-tests") return clockReply();
    return ok();
  });
});
afterEach(() => vi.useRealTimers());

function show(element: ReactNode, path: string) {
  const router = createMemoryRouter(
    [
      { path, element },
      { path: "/app", element: <p>главный экран</p> },
    ],
    { initialEntries: [path] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
type Call = [string, { body?: Record<string, unknown>; params?: { path: { session_id: string } } }];
const calls = () => post.mock.calls as Call[];
const bodyOf = (path: string) => calls().filter(([p]) => p === path).map(([, init]) => init.body);
const finishBody = () => bodyOf("/api/device/sessions/{session_id}/finish")[0];
const dots = () => screen.getAllByTestId("progress-dot").map((dot) => dot.dataset.state);

describe("ежедневное занятие /app/practice (ТЗ 8.5)", () => {
  it("вступление → самочувствие → 3 игры → «До завтра»; результаты с session_id, сессия завершена", async () => {
    show(<PracticeFlow me={ME} />, "/app/practice");
    expect(screen.getByRole("heading", { name: "Сегодняшнее занятие — 5 минут" })).toBeInTheDocument();
    click("Начать");
    expect(dots()).toEqual(["current", "todo", "todo", "todo"]);
    click(/Хорошо/);
    await screen.findByRole("button", { name: "игра sequence" });
    expect(bodyOf("/api/device/sessions")[0]).toMatchObject({ kind: "daily", context: { feeling: "good" }, assisted: false });
    expect(dots()).toEqual(["done", "current", "todo", "todo"]);
    click("игра sequence");
    click("игра pairs");
    click("игра trail");
    expect(screen.getByRole("heading", { name: "Спасибо! До завтра" })).toBeInTheDocument();
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(bodyOf("/api/device/games").map((b) => [b?.game, b?.session_id])).toEqual([
      ["sequence", "s1"], ["pairs", "s1"], ["trail", "s1"],
    ]);
    expect(finishBody()).toEqual({ steps: { wellbeing: "done", sequence: "done", pairs: "done", trail: "done" } });
    // Завершение — после всех результатов: в закрытую сессию сервер их не примет.
    expect(calls().at(-1)?.[0]).toBe("/api/device/sessions/{session_id}/finish");
    expect(screen.queryByRole("button", { name: "Выйти" })).not.toBeInTheDocument();
  });

  it("«Выйти» сохраняет завершённые игры, остальные — пропущены", async () => {
    const router = show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Хорошо/);
    fireEvent.click(await screen.findByRole("button", { name: "игра sequence" }));
    click("Выйти");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(bodyOf("/api/device/games").map((b) => b?.game)).toEqual(["sequence"]);
    expect(finishBody()).toEqual({ steps: { wellbeing: "done", sequence: "done", pairs: "skipped", trail: "skipped" } });
  });

  it("«Выйти» до начала — без сессии", async () => {
    const router = show(<PracticeFlow me={ME} />, "/app/practice");
    click("Выйти");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(post).not.toHaveBeenCalled();
  });

  it("«С поддержкой»: сначала «Рядом есть родственник?», можно пройти самому", async () => {
    show(<PracticeFlow me={{ ...ME, support_level: "supported" }} />, "/app/practice");
    expect(screen.getByRole("heading", { name: "Рядом есть родственник?" })).toBeInTheDocument();
    click("Пройти самому");
    click("Начать");
    click(/Хорошо/);
    await screen.findByRole("button", { name: "игра sequence" });
    expect(bodyOf("/api/device/sessions")[0]).toMatchObject({ assisted: false });
  });

  it("ошибка старта — «Попробовать ещё раз» с тем же самочувствием", async () => {
    post.mockImplementationOnce(async () => fail(500));
    show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Плохо/);
    fireEvent.click(await screen.findByRole("button", { name: "Попробовать ещё раз" }));
    await screen.findByRole("button", { name: "игра sequence" });
    expect(bodyOf("/api/device/sessions").map((b) => b?.context)).toEqual([{ feeling: "bad" }, { feeling: "bad" }]);
  });

  it("неудачное сохранение игры — шаг пропущен", async () => {
    post.mockImplementation(async (path: string, init: Call[1]) => {
      if (path === "/api/device/sessions") return ok({ session_id: "s1", excluded_from_index: false, excluded_reason: null });
      return init.body?.game === "pairs" ? fail(422) : ok();
    });
    show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Хорошо/);
    fireEvent.click(await screen.findByRole("button", { name: "игра sequence" }));
    click("игра pairs");
    click("игра trail");
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(finishBody()).toEqual({ steps: { wellbeing: "done", sequence: "done", pairs: "skipped", trail: "done" } });
  });
});

describe("ежемесячная проверка /app/check (ТЗ 8.5)", () => {
  async function passCheck() {
    click("Начать");
    click(/Хорошо/);
    click("Да"); // хорошо спали
    fireEvent.click(await screen.findByRole("button", { name: "запомнил" }));
    click("ориентация");
    click("часы");
    click("вспомнил");
  }

  it("шаги 1–9 по порядку; речь и настроение пропущены до фазы 7; в конце только «Спасибо»", async () => {
    show(<CheckFlow me={ME} />, "/app/check");
    expect(screen.getByRole("heading", { name: "Несколько простых заданий, около 8 минут" })).toBeInTheDocument();
    await passCheck();
    expect(screen.getByRole("heading", { name: "Спасибо! Вы молодец!" })).toBeInTheDocument();
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(calls().map(([path]) => path)).toEqual([
      "/api/device/sessions",
      "/api/device/games",
      "/api/device/clock-tests",
      "/api/device/games",
      "/api/device/sessions/{session_id}/finish",
    ]);
    expect(bodyOf("/api/device/sessions")[0]).toMatchObject({ kind: "screening", context: { feeling: "good", slept_well: true } });
    expect(bodyOf("/api/device/games").map((b) => [b?.game, b?.metrics])).toEqual([
      ["orientation", { score: 5, wrong: [], answer_ms: [1, 1, 1, 1, 1] }],
      ["recall", { hits: 2, duration_ms: 4000 }],
    ]);
    expect(bodyOf("/api/device/clock-tests")[0]).toMatchObject({ session_id: "s1" });
    expect(finishBody()).toEqual({
      steps: { wellbeing: "done", memorize: "done", orientation: "done", clock: "done", recall: "done", speech: "skipped", mood: "skipped" },
    });
    expect(screen.queryByText(/балл|из 5/i)).not.toBeInTheDocument();
  });

  it("«Плохо» → перенести: без сессии, назад на главный, баннер остаётся", async () => {
    const router = show(<CheckFlow me={ME} />, "/app/check");
    click("Начать");
    click(/Плохо/);
    click("Нет"); // плохо спали
    click("Да, потом");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(post).not.toHaveBeenCalled();
  });

  it("«Домой» посреди проверки не завершает её — test_due не сбрасывается", async () => {
    const router = show(<CheckFlow me={ME} />, "/app/check");
    click("Начать");
    click(/Хорошо/);
    click("Да");
    await screen.findByRole("button", { name: "запомнил" });
    fireEvent.click(screen.getByRole("link", { name: "Домой" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(calls().map(([path]) => path)).toEqual(["/api/device/sessions"]);
  });

  it("тест часов без модели (503) — шаг пропущен, проверка продолжается (QUESTION-14)", async () => {
    clockReply = () => fail(503);
    show(<CheckFlow me={ME} />, "/app/check");
    await passCheck();
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(finishBody()?.steps).toMatchObject({ clock: "skipped", recall: "done" });
  });

  it("«С поддержкой»: без родственника недоступна, с родственником — assisted", async () => {
    show(<CheckFlow me={{ ...ME, support_level: "supported" }} />, "/app/check");
    expect(screen.getByText(/проходят вместе с родственником/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Пройти самому" })).not.toBeInTheDocument();
    click("Я рядом и помогаю");
    click("Начать");
    click(/Хорошо/);
    click("Да");
    await screen.findByRole("button", { name: "запомнил" });
    expect(bodyOf("/api/device/sessions")[0]).toMatchObject({ kind: "screening", assisted: true });
  });
});

describe("«Под присмотром» (ТЗ 8.16.2)", () => {
  it("занятия и проверка недоступны", () => {
    const me = { ...ME, support_level: "supervised" as const };
    show(<PracticeFlow me={me} />, "/app/practice");
    expect(screen.getByText("Этот раздел сейчас недоступен")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Домой" })).toHaveAttribute("href", "/app");
  });

  it("проверка тоже", () => {
    show(<CheckFlow me={{ ...ME, support_level: "supervised" }} />, "/app/check");
    expect(screen.getByText("Этот раздел сейчас недоступен")).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });
});
