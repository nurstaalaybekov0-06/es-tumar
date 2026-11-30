import { describe, expect, it } from "vitest";

import input from "@/test/fixtures/clock-input.json";

import { advance, buildTimeline, LONG_PAUSE_MS, strokesAt, timeAtFraction } from "./replay";
import type { ClockInput } from "./types";

const data = input as ClockInput;

function tiny(): ClockInput {
  return {
    canvas: { width: 360, height: 360, dpr: 1 },
    phases: [
      { name: "contour", shown_at: 0, done_at: 1000 },
      { name: "numbers", shown_at: 1001, done_at: 9000 },
    ],
    strokes: [
      { phase: "contour", undone: false, points: [[0, 0, 200, 0.5], [10, 10, 600, 0.5]] },
      { phase: "numbers", undone: true, points: [[5, 5, 1500, 0.5], [6, 6, 1600, 0.5]] },
      { phase: "numbers", undone: false, points: [[7, 7, 5000, 0.5], [8, 8, 5400, 0.5]] },
    ],
    events: [{ type: "undo", phase: "numbers", t: 1700 }],
  };
}

describe("buildTimeline (ТЗ 8.1.10)", () => {
  it("цветные отрезки рисования и серые паузы покрывают время без дыр", () => {
    const tl = buildTimeline(tiny());
    expect(tl.start).toBe(0);
    expect(tl.end).toBe(9000);
    expect(tl.segments.map((s) => [s.kind, s.start, s.end])).toEqual([
      ["pause", 0, 200],
      ["ink", 200, 600],
      ["pause", 600, 1500],
      ["ink", 1500, 1600],
      ["pause", 1600, 5000],
      ["ink", 5000, 5400],
      ["pause", 5400, 9000],
    ]);
    for (let i = 1; i < tl.segments.length; i += 1) expect(tl.segments[i]!.start).toBe(tl.segments[i - 1]!.end);
  });

  it("паузы длиннее 3 с подсвечены, отменённые штрихи помечены", () => {
    const tl = buildTimeline(tiny());
    const longPauses = tl.segments.filter((s) => s.long);
    expect(longPauses.map((s) => [s.start, s.end])).toEqual([
      [1600, 5000],
      [5400, 9000],
    ]);
    expect(longPauses.every((s) => s.end - s.start > LONG_PAUSE_MS)).toBe(true);
    expect(tl.segments.find((s) => s.kind === "ink" && s.undone)?.start).toBe(1500);
  });

  it("на настоящем рисунке полоса начинается с показа первого этапа и заканчивается последним", () => {
    const tl = buildTimeline(data);
    expect(tl.start).toBe(data.phases[0]!.shown_at);
    expect(tl.end).toBe(data.phases[data.phases.length - 1]!.done_at);
    expect(tl.segments.filter((s) => s.kind === "ink").length).toBe(data.strokes.length);
  });
});

describe("strokesAt", () => {
  it("рисунок к моменту t: только точки с временем ≤ t, частично нарисованный штрих обрезается", () => {
    expect(strokesAt(tiny(), 100)).toEqual([]);
    expect(strokesAt(tiny(), 300)).toEqual([{ points: [[0, 0]], undone: false }]);
    const later = strokesAt(tiny(), 1550);
    expect(later).toHaveLength(2);
    expect(later[1]).toEqual({ points: [[5, 5]], undone: true });
    expect(strokesAt(tiny(), 10_000).map((s) => s.points.length)).toEqual([2, 2, 2]);
  });
});

describe("перемотка и шаг", () => {
  it("доля полосы → время, с ограничением краёв", () => {
    const tl = buildTimeline(tiny());
    expect(timeAtFraction(tl, 0.5)).toBe(4500);
    expect(timeAtFraction(tl, -1)).toBe(0);
    expect(timeAtFraction(tl, 2)).toBe(9000);
  });

  it("скорость 1×, 2×, 4× и остановка в конце", () => {
    const tl = buildTimeline(tiny());
    expect(advance(1000, 100, 1, tl)).toBe(1100);
    expect(advance(1000, 100, 2, tl)).toBe(1200);
    expect(advance(1000, 100, 4, tl)).toBe(1400);
    expect(advance(8990, 100, 4, tl)).toBe(9000);
  });
});
