import "@/i18n";

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClockTestFlow } from "./ClockTestFlow";
import type { ClockInput } from "./types";

vi.mock("@/lib/voice", () => ({ playPhrase: vi.fn(() => Promise.resolve(true)), stopSpeech: vi.fn() }));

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
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it("три этапа с инструкциями; пустой этап — подтверждение; результат — формат 8.1.3", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onComplete = vi.fn<(input: ClockInput) => void>();
    render(<ClockTestFlow onComplete={onComplete} />);

    expect(screen.getByRole("heading", { name: "Нарисуйте круг — циферблат часов" })).toBeInTheDocument();
    draw();
    await user.click(screen.getByRole("button", { name: "Готово" }));

    expect(screen.getByRole("heading", { name: /Расставьте на циферблате все цифры/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Готово" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Вы ничего не нарисовали. Перейти дальше?");
    await user.click(screen.getByRole("button", { name: "Нет, нарисую" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Готово" }));
    await user.click(screen.getByRole("button", { name: "Да, дальше" }));

    expect(screen.getByRole("heading", { name: /Нарисуйте стрелки/ })).toBeInTheDocument();
    draw();
    draw();
    await user.click(screen.getByRole("button", { name: "Стереть последнее" }));
    await user.click(screen.getByRole("button", { name: "Готово" }));

    expect(onComplete).toHaveBeenCalledOnce();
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

  it("на время теста страница не прокручивается и не масштабируется", () => {
    const { unmount } = render(<ClockTestFlow onComplete={vi.fn()} />);
    expect(document.documentElement.style.touchAction).toBe("none");
    expect(document.body.style.overscrollBehavior).toBe("none");
    unmount();
    expect(document.documentElement.style.touchAction).toBe("");
  });

  it("3 минуты без активности — мягкая подсказка с инструкцией", async () => {
    render(<ClockTestFlow onComplete={vi.fn()} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(3 * 60 * 1000 + 6000);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Не торопитесь. Задание: Нарисуйте круг — циферблат часов");
  });
});
