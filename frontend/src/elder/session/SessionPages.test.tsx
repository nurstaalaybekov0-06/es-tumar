import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/api/client";
import { i18n } from "@/i18n";
import { DEVICE_TOKEN_KEY } from "@/lib/session";

import { MIN_RECALL_DELAY_MS } from "../check/recall";
import { layoutOfDay } from "../games/trail";
import { CheckFlow } from "./CheckPage";
import { PracticeFlow } from "./PracticePage";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/api/client", async (importOriginal) => ({ ...(await importOriginal<object>()), api: { POST: post } }));
vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));
// Игры, часы, запоминание и ориентация проверены в своих тестах (3.6, 3.7, 2.x) — здесь только порядок шагов и отправки.
vi.mock("../games/GameRunner", () => ({
  GameRunner: ({ game, layoutId, onFinish }: { game: string; layoutId: number; onFinish: (r: unknown) => void }) => (
    <button type="button" data-layout={layoutId} onClick={() => {
      const result = { metrics: { game }, startedAt: new Date(), finishedAt: new Date() };
      onFinish(result);
      onFinish(result); // Повтор из дочерней игры до следующего рендера.
    }}>
      {`игра ${game}`}
    </button>
  ),
}));
vi.mock("@/features/clock/ClockTestFlow", () => ({
  ClockTestFlow: ({ elderProgress, onComplete }: { elderProgress: ReactNode; onComplete: (input: object) => void }) => (
    <>
      {elderProgress}
      <button type="button" onClick={() => onComplete({ strokes: [] })}>часы</button>
    </>
  ),
}));
const timing = () => ({ startedAt: new Date(), finishedAt: new Date() });
vi.mock("../check/RecallGame", () => ({
  RecallMemorize: ({ onDone }: { onDone: () => void }) => <button type="button" onClick={onDone}>запомнил</button>,
  RecallChoose: ({ onDone }: { onDone: (m: object, time: ReturnType<typeof timing>) => void }) => (
    <button type="button" onClick={() => onDone({ hits: 2, duration_ms: 4000 }, timing())}>вспомнил</button>
  ),
}));
vi.mock("../check/OrientationTest", () => ({
  OrientationTest: ({ onDone }: { onDone: (m: object, time: ReturnType<typeof timing>) => void }) => (
    <button type="button" onClick={() => onDone({ score: 5, wrong: [], answer_ms: [1, 1, 1, 1, 1] }, timing())}>ориентация</button>
  ),
}));

const ME: Schemas["DeviceMe"] = {
  id: "r1", display_name: "Апа", locale: "ru", grammatical_gender: "f", timezone: "Asia/Bishkek",
  home_address: null, home_lat: null, home_lng: null, support_level: "independent",
  wears_glasses: false, hearing_aid: false, show_results_to_elder: false, checkin_enabled: false,
  checkin_deadline: "11:00:00", checked_in_today: false, fall_detection_enabled: false, consent_given: true,
  test_due: true, practiced_today: false, screenings_done: 0, messages: [], relatives: [],
};

const ok = (data: unknown = {}) => ({ data, error: undefined, response: new Response(null, { status: 201 }) });
const fail = (status: number, code = "X") => ({ data: undefined, error: { code, message: "x" }, response: new Response(null, { status }) });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let clockReply: () => unknown = () => ok();

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  localStorage.setItem(DEVICE_TOKEN_KEY, crypto.randomUUID());
  clockReply = () => ok();
  post.mockReset();
  post.mockImplementation(async (path: string) => {
    if (path === "/api/device/sessions") return ok({ session_id: "s1", excluded_from_index: false, excluded_reason: null });
    if (path === "/api/device/clock-tests") return clockReply();
    return ok();
  });
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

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
    <StrictMode>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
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
    expect(screen.getByRole("status")).toHaveTextContent("Шаг 1 из 4");
    expect(screen.getByRole("heading", { name: "Как вы себя чувствуете сегодня?" })).toHaveFocus();
    click(/Хорошо/);
    await screen.findByRole("button", { name: "игра sequence" });
    expect(bodyOf("/api/device/sessions")[0]).toMatchObject({ kind: "daily", context: { feeling: "good" }, assisted: false });
    expect(dots()).toEqual(["done", "current", "todo", "todo"]);
    click("игра sequence");
    click("игра pairs");
    click("игра trail");
    expect(await screen.findByRole("heading", { name: "Спасибо! До завтра" })).toBeInTheDocument();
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

  it("выход во время создания занятия ждёт session_id, двойной ответ не создаёт вторую сессию", async () => {
    const pending = deferred<ReturnType<typeof ok>>();
    post.mockImplementationOnce(() => pending.promise);
    const router = show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Хорошо/);
    expect(screen.getByRole("button", { name: /Плохо/ })).toBeDisabled();
    click(/Плохо/);
    click("Выйти");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(calls().map(([path]) => path)).toEqual(["/api/device/sessions"]);
    await act(async () => pending.resolve(ok({ session_id: "s1" })));
    await waitFor(() => expect(finishBody()).toEqual({
      steps: { wellbeing: "done", sequence: "skipped", pairs: "skipped", trail: "skipped" },
    }));
    expect(bodyOf("/api/device/sessions/{session_id}/finish")).toHaveLength(1);
  });

  it("уход через «Домой» ждёт сохранения игры и отправляет finish один раз", async () => {
    const pending = deferred<ReturnType<typeof ok>>();
    post.mockImplementation(async (path: string) => {
      if (path === "/api/device/sessions") return ok({ session_id: "s1" });
      return path === "/api/device/games" ? pending.promise : ok();
    });
    const router = show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Хорошо/);
    fireEvent.click(await screen.findByRole("button", { name: "игра sequence" }));
    click("Домой");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(finishBody()).toBeUndefined();
    await act(async () => pending.resolve(ok()));
    expect(finishBody()?.steps).toMatchObject({ sequence: "done" });
    expect(bodyOf("/api/device/games")).toHaveLength(1);
    expect(bodyOf("/api/device/sessions/{session_id}/finish")).toHaveLength(1);
  });

  it("раскладка trail берётся в местный день выхода на шаг", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T17:59:59Z"));
    show(<PracticeFlow me={ME} />, "/app/practice");
    click("Начать");
    click(/Хорошо/);
    fireEvent.click(await screen.findByRole("button", { name: "игра sequence" }));
    vi.setSystemTime(new Date("2026-12-01T18:00:00Z"));
    click("игра pairs");
    expect(screen.getByRole("button", { name: "игра trail" })).toHaveAttribute("data-layout", String(layoutOfDay(ME.id, "2026-12-02")));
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
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    click("Начать");
    click(/Хорошо/);
    click("Да"); // хорошо спали
    fireEvent.click(await screen.findByRole("button", { name: "запомнил" }));
    click("ориентация");
    vi.setSystemTime(new Date(Date.now() + MIN_RECALL_DELAY_MS));
    click("часы");
    fireEvent.click(await screen.findByRole("button", { name: "вспомнил" }));
  }

  it("шаги 1–9 по порядку; речь и настроение пропущены до фазы 7; в конце только «Спасибо»", async () => {
    show(<CheckFlow me={ME} />, "/app/check");
    expect(screen.getByRole("heading", { name: "Несколько простых заданий, около 8 минут" })).toBeInTheDocument();
    await passCheck();
    expect(await screen.findByRole("heading", { name: "Спасибо! Вы молодец!" })).toBeInTheDocument();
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
    clockReply = () => fail(503, "RECOGNIZER_UNAVAILABLE");
    show(<CheckFlow me={ME} />, "/app/check");
    await passCheck();
    await waitFor(() => expect(finishBody()).toBeDefined());
    expect(finishBody()?.steps).toMatchObject({ clock: "skipped", recall: "done" });
  });

  it("вспоминание появляется через три минуты после запоминания", async () => {
    show(<CheckFlow me={ME} />, "/app/check");
    click("Начать");
    click(/Хорошо/);
    click("Да");
    const memorized = await screen.findByRole("button", { name: "запомнил" });
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    fireEvent.click(memorized);
    click("ориентация");
    click("часы");
    expect(screen.getByRole("heading", { name: /Немного отдохните/ })).toHaveFocus();
    act(() => vi.advanceTimersByTime(MIN_RECALL_DELAY_MS - 1));
    expect(screen.queryByRole("button", { name: "вспомнил" })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("button", { name: "вспомнил" })).toBeInTheDocument();
  });

  it("ошибка записи обязательного шага оставляет проверку открытой, повторяет только этот шаг", async () => {
    clockReply = vi.fn().mockReturnValueOnce(fail(503)).mockReturnValue(ok());
    show(<CheckFlow me={ME} />, "/app/check");
    await passCheck();
    expect(await screen.findByRole("button", { name: "Попробовать ещё раз" })).toHaveFocus();
    expect(finishBody()).toBeUndefined();
    expect(screen.queryByText("Спасибо! Вы молодец!")).not.toBeInTheDocument();
    click("Попробовать ещё раз");
    expect(await screen.findByRole("heading", { name: "Спасибо! Вы молодец!" })).toBeInTheDocument();
    expect(bodyOf("/api/device/games")).toHaveLength(2);
    expect(bodyOf("/api/device/clock-tests")).toHaveLength(2);
    expect(bodyOf("/api/device/sessions/{session_id}/finish")).toHaveLength(1);
  });

  it("ошибка finish требует повтора и не загружает результаты повторно", async () => {
    let failed = false;
    post.mockImplementation(async (path: string) => {
      if (path === "/api/device/sessions") return ok({ session_id: "s1" });
      if (path.endsWith("/finish") && !failed) {
        failed = true;
        return fail(500);
      }
      return ok();
    });
    show(<CheckFlow me={ME} />, "/app/check");
    await passCheck();
    fireEvent.click(await screen.findByRole("button", { name: "Попробовать ещё раз" }));
    expect(await screen.findByRole("heading", { name: "Спасибо! Вы молодец!" })).toBeInTheDocument();
    expect(bodyOf("/api/device/games")).toHaveLength(2);
    expect(bodyOf("/api/device/clock-tests")).toHaveLength(1);
    const reports = bodyOf("/api/device/sessions/{session_id}/finish");
    expect(reports).toHaveLength(2);
    expect(reports[0]).toEqual(reports[1]);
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
