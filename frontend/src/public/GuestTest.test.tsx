import "@/i18n";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import input from "@/test/fixtures/clock-input.json";
import score from "@/test/fixtures/clock-score.json";

import { GUEST_RESULT_KEY, GuestTest } from "./GuestTest";

const scoreGuestClock = vi.fn();
vi.mock("@/features/clock/api", () => ({ scoreGuestClock: (...args: unknown[]) => scoreGuestClock(...args) }));
// Холст заменяем кнопкой, которая сразу «рисует» готовый рисунок — сам холст проверяют отдельные тесты.
vi.mock("@/features/clock/ClockTestFlow", () => ({
  ClockTestFlow: ({ onComplete }: { onComplete: (i: unknown) => void }) => (
    <button type="button" onClick={() => onComplete(input)}>
      finish-drawing
    </button>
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
    await user.click(screen.getByRole("button", { name: "1–4 года" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));

    expect(screen.getByRole("status")).toHaveTextContent("Анализирую рисунок…");
    expect(scoreGuestClock).toHaveBeenCalledWith(input, "ru", 3);
    resolve({ data: score, response: new Response(null, { status: 200 }) });

    expect(await screen.findByTestId("clock-total")).toHaveTextContent("8 из 10");
    expect(JSON.parse(sessionStorage.getItem(GUEST_RESULT_KEY) ?? "{}").result.total).toBe(8);
  });

  it("«не хочу отвечать» — без education_years", async () => {
    const user = userEvent.setup();
    scoreGuestClock.mockResolvedValue({ data: score, response: new Response(null, { status: 200 }) });
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "Не хочу отвечать" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    await screen.findByTestId("clock-total");
    expect(scoreGuestClock).toHaveBeenCalledWith(input, "ru", null);
  });

  it("после перезагрузки показывается сохранённый результат; «Пройти ещё раз» его стирает", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify({ input, result: score }));
    renderPage();
    expect(screen.getByTestId("clock-total")).toHaveTextContent("8 из 10");
    await user.click(screen.getByRole("button", { name: "Пройти ещё раз" }));
    expect(sessionStorage.getItem(GUEST_RESULT_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Начать" })).toBeInTheDocument();
  });

  it.each([
    [429, "Слишком много попыток подряд"],
    [503, "Разбор рисунков временно недоступен"],
    [422, "Рисунок не удалось разобрать"],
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
  });

  it("нет сети → сообщение про интернет", async () => {
    const user = userEvent.setup();
    scoreGuestClock.mockRejectedValue(new TypeError("Failed to fetch"));
    renderPage();
    await user.click(screen.getByRole("button", { name: "Начать" }));
    await user.click(screen.getByRole("button", { name: "5–9 лет" }));
    await user.click(screen.getByRole("button", { name: "finish-drawing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Проверьте интернет");
  });

  it("«Создать аккаунт семьи» ведёт на регистрацию", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(GUEST_RESULT_KEY, JSON.stringify({ input, result: score }));
    const router = renderPage();
    await user.click(screen.getByRole("button", { name: "Следить за динамикой — создать аккаунт семьи" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/auth/register"));
  });
});
