import "@/i18n";

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { playPhrase, stopSpeech } from "@/lib/voice";

import { ClockTestFlow } from "./ClockTestFlow";
import { INACTIVITY_HINT_MS } from "./config";
import type { ClockInput } from "./types";

vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));

const needsDialogMock = typeof HTMLDialogElement.prototype.showModal !== "function";
if (needsDialogMock) {
  // jsdom не реализует открытие в модальном слое и начальную установку фокуса.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector("button")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

function draw() {
  const canvas = screen.getByTestId("clock-canvas");
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect); // prettier-ignore
  fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 150, clientY: 120 });
  fireEvent.pointerUp(canvas, { pointerId: 1 });
}

describe("ClockTestFlow (ТЗ 8.1.2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("три этапа с инструкциями; пустой этап — подтверждение; результат — формат 8.1.3", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onComplete = vi.fn<(input: ClockInput) => void>();
    render(<ClockTestFlow onComplete={onComplete} />);

    expect(screen.getByRole("heading", { name: "Нарисуйте круг — циферблат часов" })).toBeInTheDocument();
    expect(screen.getByRole("heading")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Повторить" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Готово" })).toHaveFocus();
    draw();
    await user.click(screen.getByRole("button", { name: "Готово" }));

    expect(screen.getByRole("heading", { name: /Расставьте на циферблате все цифры/ })).toBeInTheDocument();
    expect(screen.getByRole("heading")).toHaveFocus();
    expect(playPhrase).toHaveBeenLastCalledWith("clock_numbers", expect.stringMatching(/Расставьте/), "ru");
    await user.click(screen.getByRole("button", { name: "Готово" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Вы ничего не нарисовали. Перейти дальше?");
    expect(screen.getByRole("button", { name: "Нет, нарисую" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Нет, нарисую" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Готово" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Готово" }));
    await user.click(screen.getByRole("button", { name: "Да, дальше" }));

    expect(screen.getByRole("heading", { name: /Нарисуйте стрелки/ })).toBeInTheDocument();
    draw();
    draw();
    await user.click(screen.getByRole("button", { name: "Стереть последнее" }));
    await user.click(screen.getByRole("button", { name: "Готово" }));

    expect(onComplete).toHaveBeenCalledOnce();
    expect(stopSpeech).toHaveBeenCalledOnce();
    const input = onComplete.mock.calls[0]![0];
    expect(input.phases.map((p) => p.name)).toEqual(["contour", "numbers", "hands"]);
    expect(input.phases.every((p) => typeof p.done_at === "number")).toBe(true);
    expect(input.strokes.map((s) => [s.phase, s.undone])).toEqual([
      ["contour", false],
      ["hands", false],
      ["hands", true],
    ]);
    expect(input.events?.map((e) => e.type)).toEqual(["undo"]);
  });

  it("в проверке есть «Домой», прогресс, крупные кнопки и озвучка первого этапа", () => {
    render(<MemoryRouter><ClockTestFlow onComplete={vi.fn()} elderProgress={<p role="status">Шаг 4 из 5</p>} /></MemoryRouter>);
    expect(screen.getByText("Шаг 4 из 5")).toBeInTheDocument();
    const home = screen.getByRole("link", { name: "Домой" });
    expect(home).toHaveAttribute("href", "/app");
    for (const control of [home, ...screen.getAllByRole("button")]) {
      expect(control).toHaveClass("min-h-control-lg");
    }
    expect(screen.getByRole("heading")).toHaveClass("text-elder-h");
    act(() => vi.advanceTimersByTime(1));
    expect(playPhrase).toHaveBeenCalledTimes(1);
    expect(playPhrase).toHaveBeenCalledWith("clock_contour", expect.any(String), "ru");
  });

  it("на время теста страница не прокручивается и не масштабируется", () => {
    const { unmount } = render(<ClockTestFlow onComplete={vi.fn()} />);
    expect(document.documentElement.style.touchAction).toBe("none");
    expect(document.body.style.overscrollBehavior).toBe("none");
    unmount();
    expect(document.documentElement.style.touchAction).toBe("");
  });

  it("3 минуты без активности — мягкая подсказка с инструкцией", async () => {
    render(<ClockTestFlow onComplete={vi.fn()} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await act(async () => {
      vi.advanceTimersByTime(INACTIVITY_HINT_MS);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Не торопитесь. Задание: Нарисуйте круг — циферблат часов");
    expect(playPhrase).toHaveBeenLastCalledWith("clock_contour", "Нарисуйте круг — циферблат часов", "ru");
  });

  it("ручное повторение обновляет таймер и подсказка исчезает после штриха", () => {
    render(<ClockTestFlow onComplete={vi.fn()} />);
    act(() => vi.advanceTimersByTime(INACTIVITY_HINT_MS / 2));
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    act(() => vi.advanceTimersByTime(INACTIVITY_HINT_MS / 2));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(INACTIVITY_HINT_MS / 2 + 20));
    expect(screen.getByRole("status")).toHaveTextContent("Не торопитесь");
    draw();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("Esc закрывает подтверждение, а перезапуск очищает только текущий этап", () => {
    render(<ClockTestFlow onComplete={vi.fn()} />);
    const done = screen.getByRole("button", { name: "Готово" });
    fireEvent.click(done);
    fireEvent(screen.getByRole("alertdialog"), new Event("cancel", { bubbles: true, cancelable: true }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(done).toHaveFocus();
    draw();
    fireEvent.click(screen.getByRole("button", { name: "Начать этап заново" }));
    expect(screen.getByRole("button", { name: "Стереть последнее" })).toBeDisabled();
    fireEvent.click(done);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});
