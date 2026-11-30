import "@/i18n";

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "@/i18n";
import input from "@/test/fixtures/clock-input.json";
import score from "@/test/fixtures/clock-score.json";

import type { ClockScore } from "./api";
import { ClockInspector } from "./ClockInspector";
import type { ClockInput } from "./types";

const data = input as ClockInput;
const detected = (score as unknown as ClockScore).detected;

const frames = new Map<number, FrameRequestCallback>();
let now = 0;
beforeEach(() => {
  frames.clear();
  now = 0;
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.set(++id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await act(() => setLanguage("ru"));
});

function runFrames(ms: number) {
  act(() => {
    now += ms;
    const pending = [...frames.values()];
    frames.clear();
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
    const layerNames = {
      circle: "Подогнанный круг",
      expected: "Места цифр",
      numbers: "Найденные цифры",
      missing: "Пропущенные цифры",
      hands: "Стрелки и цели",
    };
    const overlay = screen.getByTestId("clock-overlay");
    for (const [layer, name] of Object.entries(layerNames)) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("aria-pressed", "true");
      await user.click(button);
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(overlay.querySelector(`[data-layer="${layer}"]`)).not.toBeInTheDocument();
      expect(overlay.querySelectorAll("[data-layer]")).toHaveLength(4);
      await user.click(button);
      expect(overlay.querySelector(`[data-layer="${layer}"]`)).toBeInTheDocument();
    }
    const missing = screen.getByRole("button", { name: "Пропущенные цифры" });
    expect(missing).toHaveAttribute("aria-pressed", "true");
    await user.click(missing);
    expect(missing).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("4?")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Разбор на рисунке" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("clock-overlay")).not.toBeInTheDocument();
  });

  it("рисунок и все маркеры используют один viewBox на прямоугольном холсте при DPR 3", () => {
    const { circle, numbers, expected_positions, hands } = detected;
    const [x, y] = [circle.cx, circle.cy];
    const [ok, shifted] = numbers;
    const drawing: ClockInput = {
      ...data,
      canvas: { width: 400, height: 300, dpr: 3 },
      strokes: [{ phase: "hands", undone: false, points: [[x, y, 30000, 0.5], [hands[0]!.x2, hands[0]!.y2, 32000, 0.5]] }],
    };
    render(<ClockInspector input={drawing} detected={{
      ...detected,
      numbers: [ok!, { ...shifted!, status: "misplaced" }],
      unrecognized: [{ bbox: [80, 90, 100, 120] }],
    }} />);
    const svg = screen.getByRole("img", { name: "Рисунок часов" });
    expect(svg).toHaveAttribute("viewBox", "0 0 400 300");
    const overlay = screen.getByTestId("clock-overlay");
    expect(svg).toContainElement(overlay);
    const ink = svg.querySelector("polyline")!;
    const hand = overlay.querySelector('[data-layer="hands"] line[stroke="var(--color-lake)"]')!;
    expect(ink).toHaveAttribute("points", `${hand.getAttribute("x1")},${hand.getAttribute("y1")} ${hand.getAttribute("x2")},${hand.getAttribute("y2")}`);
    expect(overlay.querySelector('[data-layer="circle"]')).toHaveAttribute("stroke-dasharray", "7 6");

    const [dot] = overlay.querySelectorAll('[data-layer="expected"] circle');
    expect(dot).toHaveAttribute("fill", "var(--color-ink-muted)");
    expect(dot).toHaveAttribute("cx", String(expected_positions[0]!.x));
    // Бэкенд округляет центр, радиус и ожидаемые координаты отдельно.
    expect(Math.abs(Math.hypot(Number(dot!.getAttribute("cx")) - x, Number(dot!.getAttribute("cy")) - y) - 0.82 * circle.r)).toBeLessThan(0.2);

    const [green, orange] = overlay.querySelectorAll('[data-layer="numbers"] circle');
    expect(green).toHaveAttribute("cx", String(ok!.cx));
    expect(green).toHaveAttribute("stroke", "var(--color-primary)");
    expect(orange).toHaveAttribute("cy", String(shifted!.cy));
    expect(orange).toHaveAttribute("stroke", "var(--color-level-notable-fg)");
    const extra = overlay.querySelector('[data-layer="numbers"] rect');
    expect(extra).toHaveAttribute("x", "76");
    expect(extra).toHaveAttribute("stroke", "var(--color-danger)");
    const missing = screen.getByText("4?");
    expect(missing).toHaveAttribute("x", String(expected_positions.find((pos) => pos.n === 4)!.x));
    expect(missing).toHaveAttribute("y", String(expected_positions.find((pos) => pos.n === 4)!.y));
    expect(missing).toHaveAttribute("fill", "var(--color-danger)");
    const target = overlay.querySelector('[data-layer="hands"] line[stroke="var(--color-primary)"]')!;
    const theta = ((Math.atan2(Number(target.getAttribute("x2")) - x, y - Number(target.getAttribute("y2"))) * 180) / Math.PI + 360) % 360;
    expect(theta).toBeCloseTo(hands[0]!.target!);
    expect(target).toHaveAttribute("stroke-dasharray", "6 5");
    expect(screen.getByText("336°")).toBeInTheDocument();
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
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(5.016);
    expect(screen.getByRole("button", { name: "Пауза" })).toBeInTheDocument();
    for (let i = 0; i < 40 && frames.size; i += 1) runFrames(5000);
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(total);
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeInTheDocument();
    expect(screen.getByTestId("clock-overlay")).toBeInTheDocument();
    expect(frames.size).toBe(0);
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    expect(slider).toHaveAttribute("aria-valuenow", "0");
  });

  it("скорость 4× — время идёт вчетверо быстрее", async () => {
    const user = userEvent.setup();
    render(<ClockInspector input={data} detected={detected} />);
    await user.click(screen.getByRole("button", { name: "4×" }));
    expect(screen.getByRole("button", { name: "4×" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    runFrames(16);
    runFrames(1000);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "4.064");
  });

  it("пауза, продолжение, смена скорости на ходу и отмена кадра при размонтировании", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ClockInspector input={data} detected={detected} />);
    const slider = screen.getByRole("slider");
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    runFrames(1000);
    await user.click(screen.getByRole("button", { name: "Пауза" }));
    expect(frames.size).toBe(0);
    runFrames(1000);
    expect(slider).toHaveAttribute("aria-valuenow", "1");
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    runFrames(1000);
    await user.click(screen.getByRole("button", { name: "2×" }));
    runFrames(1000);
    expect(slider).toHaveAttribute("aria-valuenow", "4");
    expect(frames.size).toBe(1);
    unmount();
    expect(frames.size).toBe(0);
  });

  it("перемотка тапом по полосе и стрелками с клавиатуры", () => {
    render(<ClockInspector input={data} detected={detected} />);
    const slider = screen.getByRole("slider");
    const total = Number(slider.getAttribute("aria-valuemax"));
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 40, top: 0, width: 200, height: 32, right: 240, bottom: 32, x: 40, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(slider, { clientX: 140 });
    const half = Number(slider.getAttribute("aria-valuenow"));
    expect(half).toBeCloseTo(total / 2, 3);
    expect(fireEvent.keyDown(slider, { key: "ArrowLeft" })).toBe(false);
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeLessThan(half);
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBe(half);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuenow", "0");
    fireEvent.keyDown(slider, { key: "PageUp" });
    expect(Number(slider.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    fireEvent.keyDown(slider, { key: "PageDown" });
    expect(slider).toHaveAttribute("aria-valuenow", "0");
    fireEvent.keyDown(slider, { key: "End" });
    expect(slider).toHaveAttribute("aria-valuenow", String(total));
  });

  it("точное время шкалы с точкой в короткой записи и локализованная подпись", async () => {
    await setLanguage("ky");
    const user = userEvent.setup();
    const recording: ClockInput = {
      canvas: data.canvas,
      phases: [{ name: "contour", shown_at: 1000, done_at: 1250 }],
      strokes: [{ phase: "contour", undone: false, points: [[27, 41, 1125, 0.5]] }],
    };
    const { container } = render(<ClockInspector input={recording} />);
    const marker = () => container.querySelector('circle[cx="27"][cy="41"]');
    expect(marker()).toBeInTheDocument();
    const slider = screen.getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemax", "0.25");
    expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("секунда"));
    expect(slider.querySelector('[data-kind="ink"]')).toHaveClass("min-w-px");
    await user.click(screen.getByRole("button", { name: "Тартууну кайталоо" }));
    expect(marker()).not.toBeInTheDocument();
    runFrames(124);
    expect(marker()).not.toBeInTheDocument();
    runFrames(1);
    expect(slider).toHaveAttribute("aria-valuenow", "0.125");
    expect(marker()).toBeInTheDocument();
  });

  it("перемотка в конец и смена рисунка отменяют запланированный кадр", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ClockInspector input={data} detected={detected} />);
    const slider = screen.getByRole("slider");
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    fireEvent.keyDown(slider, { key: "End" });
    expect(frames.size).toBe(0);
    expect(screen.getByTestId("clock-overlay")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Повтор рисования" }));
    rerender(<ClockInspector input={{ ...data, phases: [], strokes: [], events: [] }} detected={detected} />);
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeDisabled();
    expect(slider).toHaveAttribute("aria-disabled", "true");
    expect(slider).toHaveAttribute("aria-valuenow", "0");
    expect(frames.size).toBe(0);
  });

  it("пустой рисунок показывает паузу и позиции, скрывает оценочный круг и отсутствующие стрелки и числа", () => {
    const noInk = {
      ...detected,
      circle: { ...detected.circle, fitted: false },
      numbers: [],
      unrecognized: [],
      missing: detected.expected_positions.map(({ n }) => n),
      hands: [],
    };
    const phases = data.phases.map((phase) => ({ ...phase, shown_at: phase.shown_at + 500, done_at: (phase.done_at ?? phase.shown_at) + 500 }));
    render(<ClockInspector input={{ ...data, phases, strokes: [], events: [] }} detected={noInk} />);
    expect(screen.getByText("В этой попытке нет штрихов. Если хотите нарисовать часы, пройдите тест ещё раз.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повтор рисования" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "1×" })).toBeDisabled();
    const overlay = screen.getByTestId("clock-overlay");
    expect(overlay.querySelector('[data-layer="circle"], [data-layer="numbers"] > *, [data-layer="hands"] > *')).not.toBeInTheDocument();
    expect(overlay.querySelectorAll('[data-layer="expected"] circle')).toHaveLength(12);
    expect(overlay.querySelectorAll('[data-layer="missing"] text')).toHaveLength(12);
    const slider = screen.getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemax", "36.927");
    expect(slider.querySelector('[data-kind="pause"]')).toHaveAttribute("data-long", "true");
  });

  it("полоса времени: рисование, паузы и подсветка пауз дольше 3 с", () => {
    render(<ClockInspector input={data} detected={detected} />);
    const bar = screen.getByTestId("replay-timeline");
    expect(bar.querySelectorAll('[data-kind="ink"]').length).toBe(data.strokes.length);
    expect(bar.querySelectorAll('[data-kind="pause"]').length).toBeGreaterThan(0);
    expect(bar.querySelector('[data-kind="pause"][data-long]')).toHaveClass("bg-apricot");
  });
});
