import "@/i18n";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import input from "@/test/fixtures/clock-input.json";
import lowEducation from "@/test/fixtures/clock-score-low-education.json";
import score from "@/test/fixtures/clock-score.json";
import { playPhrase, stopSpeech } from "@/lib/voice";

import { GUEST_RESULT_KEY, GuestTest } from "./GuestTest";

const scoreGuestClock = vi.fn();
vi.mock("@/features/clock/api", () => ({ scoreGuestClock: (...args: unknown[]) => scoreGuestClock(...args) }));
vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));
// Холст заменяем кнопкой, которая сразу «рисует» готовый рисунок — сам холст проверяют отдельные тесты.
vi.mock("@/features/clock/ClockTestFlow", () => ({
  ClockTestFlow: ({ onComplete }: { onComplete: (i: unknown) => void }) => (
    <>
      <button type="button" onClick={() => onComplete(input)}>finish-drawing</button>
      <button type="button" onClick={() => { onComplete(input); onComplete(input); }}>finish-twice</button>
    </>
  ),
}));

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: "/test", element: <GuestTest /> },
      { path: "/auth/register", element: <p>register</p> },
    ],
    { initialEntries: ["/test"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  sessionStorage.clear();
  scoreGuestClock.mockReset();
  vi.clearAllMocks();
});
afterEach(() => sessionStorage.clear());

describe("гостевой тест /test (ТЗ 7.1)", () => {
  it("вступление → образование → тест → анализ → результат; результат только в sessionStorage", async () => {
    const user = userEvent.setup();
    let resolve!: (v: unknown) => void;
    scoreGuestClock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderPage();

    expect(screen.getByText(/Это не диагноз/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    expect(screen.getByRole("heading", { name: "Сколько лет вы учились?" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Сколько лет вы учились?" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "1–4 года" }));
    expect(playPhrase).toHaveBeenCalledWith("clock_contour", "Нарисуйте круг — циферблат часов", "ru");
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));

    expect(screen.getByRole("status")).toHaveTextContent("Анализирую рисунок…");
    expect(scoreGuestClock).toHaveBeenCalledWith(input, "ru", 3, expect.any(AbortSignal));
    resolve({ data: lowEducation, response: new Response(null, { status: 200 }) });

    expect(await screen.findByTestId("clock-total")).toHaveTextContent("8 из 10");
    expect(screen.getByTestId("clock-level")).toHaveTextContent("При небольшом опыте учёбы");
    expect(screen.getByRole("heading", { name: "Результат" })).toHaveFocus();
    expect(JSON.parse(sessionStorage.getItem(GUEST_RESULT_KEY) ?? "{}").result.total).toBe(8);
    expect(localStorage.getItem(GUEST_RESULT_KEY)).toBeNull();
  });

  it("«не хочу отвечать» — без education_years", async () => {
    const user = userEvent.setup();
    scoreGuestClock.mockResolvedValue({ data: score, response: new Response(null, { status: 200 }) });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "Не хочу отвечать" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    await screen.findByTestId("clock-total");
    expect(scoreGuestClock).toHaveBeenCalledWith(input, "ru", null, expect.any(AbortSignal));
  });

  it("после перезагрузки показывается сохранённый результат; «Пройти ещё раз» его стирает", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify({ input, result: score }));
    renderPage();
    expect(screen.getByTestId("clock-total")).toHaveTextContent("8 из 10");
    await user.click(screen.getByRole("button", { name: "Пройти ещё раз" }));
    expect(sessionStorage.getItem(GUEST_RESULT_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Начать" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Тест «Нарисуй часы»" })).toHaveFocus();
  });

  it("неполная запись из sessionStorage не ломает повторный вход", () => {
    sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify({ input, result: { ...score, process: null } }));
    renderPage();
    expect(screen.getByRole("button", { name: "Начать" })).toBeInTheDocument();
  });

  it("два вызова отправки за один жест дают один запрос и уход отменяет запись результата", async () => {
    const user = userEvent.setup();
    let resolve!: (value: unknown) => void;
    scoreGuestClock.mockReturnValue(new Promise((complete) => { resolve = complete; }));
    const router = renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "Не учился(ась)" }));
    await user.click(screen.getByRole("button", { name: "finish-twice" }));
    expect(scoreGuestClock).toHaveBeenCalledOnce();
    const signal: AbortSignal = scoreGuestClock.mock.calls[0]![3];
    expect(signal.aborted).toBe(false);

    await act(() => router.navigate("/auth/register"));
    expect(stopSpeech).toHaveBeenCalled();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      resolve({ data: score, response: new Response(null, { status: 200 }) });
    });
    expect(sessionStorage.getItem(GUEST_RESULT_KEY)).toBeNull();
  });

  it.each([
    [429, "Слишком много попыток подряд"],
    [503, "Разбор рисунков временно недоступен"],
    [413, "Рисунок слишком большой"],
    [422, "Сервис не принял рисунок"],
  ])("ошибка %i → понятное сообщение и повтор", async (status, message) => {
    const user = userEvent.setup();
    scoreGuestClock.mockResolvedValueOnce({ data: undefined, error: {}, response: new Response(null, { status }) });
    scoreGuestClock.mockResolvedValueOnce({ data: score, response: new Response(null, { status: 200 }) });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "10 лет и больше" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    await user.click(screen.getByRole("button", { name: "Отправить ещё раз" }));
    expect(await screen.findByTestId("clock-total")).toBeInTheDocument();
    expect(scoreGuestClock).toHaveBeenCalledTimes(2);
    expect(scoreGuestClock.mock.calls.map(([drawing, lang, years]) => [drawing, lang, years])).toEqual([
      [input, "ru", 10],
      [input, "ru", 10],
    ]);
  });

  it("нет сети → сообщение про интернет", async () => {
    const user = userEvent.setup();
    scoreGuestClock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ data: score, response: new Response(null, { status: 200 }) });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "5–9 лет" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Проверьте интернет");
    await user.click(screen.getByRole("button", { name: "Отправить ещё раз" }));
    expect(await screen.findByTestId("clock-total")).toBeInTheDocument();
    expect(scoreGuestClock).toHaveBeenLastCalledWith(input, "ru", 7, expect.any(AbortSignal));
  });

  it("некорректный ответ 200 позволяет повторить и не попадает в sessionStorage", async () => {
    const user = userEvent.setup();
    scoreGuestClock.mockResolvedValue({ data: { total: 8 }, response: new Response(null, { status: 200 }) });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "5–9 лет" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Разбор рисунков временно недоступен");
    expect(screen.getByRole("button", { name: "Отправить ещё раз" })).toBeInTheDocument();
    expect(sessionStorage.getItem(GUEST_RESULT_KEY)).toBeNull();
  });

  it("«Создать аккаунт семьи» ведёт на регистрацию", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify({ input, result: score }));
    const router = renderPage();
    await user.click(screen.getByRole("button", { name: "Следить за динамикой — создать аккаунт семьи" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/auth/register"));
  });
});
