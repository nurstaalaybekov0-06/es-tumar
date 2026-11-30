import "@/i18n";

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import input from "@/test/fixtures/clock-input.json";
import score from "@/test/fixtures/clock-score.json";

import type { ClockScore } from "./api";
import { ClockInspector } from "./ClockInspector";
import type { ClockInput } from "./types";

const data = input as ClockInput;
const detected = (score as unknown as ClockScore).detected;

let frames: FrameRequestCallback[] = [];
let now = 0;
beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => vi.unstubAllGlobals());

function runFrames(ms: number) {
  act(() => {
    now += ms;
    const pending = frames;
    frames = [];
    for (const cb of pending) cb(now);
  });
}

describe("ClockInspector (ТЗ 8.1.9, 8.1.10)", () => {
  it("по умолчанию — готовый рисунок со слоем «что увидел ИИ»", () => {
    const { container } = render(<ClockInspector input={data} detected={detected} />);
    expect(screen.getByTestId("clock-overlay")).toBeInTheDocument();
    // пропущенные 4 и 9 — красные «призраки» на ожидаемых местах
    expect(screen.getByText("4?")).toBeInTheDocument();
    expect(screen.getByText("9?")).toBeInTheDocument();
    // отменённый штрих — бледным пунктиром
    expect(container.querySelectorAll("polyline[data-undone]").length).toBe(data.strokes.filter((s) => s.undone).length);
  });

  it("у каждого слоя свой переключатель", async () => {
    const user = userEvent.setup();
    render(<ClockInspector input={data} detected={detected} />);
    const missing = screen.getByRole("button", { name: "Пропущенные цифры" });
    expect(missing).toHaveAttribute("aria-pressed", "true");
    await user.click(missing);
    expect(missing).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("4?")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Показать разбор" }));
    expect(screen.queryByTestId("clock-overlay")).not.toBeInTheDocument();
  });

  it("повтор: ▶ начинает с начала, слой разбора скрыт, в конце повтор останавливается", async () => {
    const user = userEvent.setup();
    render(<ClockInspector input={data} detected={detected} />);
    const slider = screen.getByRole("slider");
    const total = Number(slider.getAttribute("aria-valuemax"));
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    expect(screen.queryByTestId("clock-overlay")).not.toBeInTheDocument();
    expect(slider).toHaveAttribute("aria-valuenow", "0");
    runFrames(16);
    runFrames(5000);
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(5);
    expect(screen.getByRole("button", { name: "Пауза" })).toBeInTheDocument();
    for (let i = 0; i < 40 && frames.length; i += 1) runFrames(5000);
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(total);
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeInTheDocument();
    expect(screen.getByTestId("clock-overlay")).toBeInTheDocument();
  });

  it("скорость 4× — время идёт вчетверо быстрее", async () => {
    const user = userEvent.setup();
    render(<ClockInspector input={data} detected={detected} />);
    await user.click(screen.getByRole("button", { name: "4×" }));
    expect(screen.getByRole("button", { name: "4×" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    runFrames(16);
    runFrames(1000);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "4");
  });

  it("перемотка тапом по полосе и стрелками с клавиатуры", () => {
    render(<ClockInspector input={data} detected={detected} />);
    const slider = screen.getByRole("slider");
    const total = Number(slider.getAttribute("aria-valuemax"));
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 200, height: 32, right: 200, bottom: 32, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect); // prettier-ignore
    fireEvent.click(slider, { clientX: 100 });
    const half = Number(slider.getAttribute("aria-valuenow"));
    expect(Math.abs(half - total / 2)).toBeLessThanOrEqual(1);
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeLessThan(half);
  });

  it("полоса времени: рисование, паузы и подсветка пауз дольше 3 с", () => {
    render(<ClockInspector input={data} detected={detected} />);
    const bar = screen.getByTestId("replay-timeline");
    expect(bar.querySelectorAll('[data-kind="ink"]').length).toBe(data.strokes.length);
    expect(bar.querySelectorAll('[data-kind="pause"]').length).toBeGreaterThan(0);
  });
});
