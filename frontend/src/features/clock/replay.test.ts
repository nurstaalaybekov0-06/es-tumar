import { describe, expect, it } from "vitest";

import input from "@/test/fixtures/clock-input.json";

import { LONG_PAUSE_MS } from "./config";
import { advance, buildTimeline, pointCountAt, prepareStrokes, timeAtFraction } from "./replay";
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

  it("пустые этапы сохраняют отсчёт от первого показа и порог паузы строго больше 3 с", () => {
    const input = tiny();
    input.strokes = [];
    input.events = [];
    input.phases = [
      { name: "contour", shown_at: 800, done_at: 1800 },
      { name: "numbers", shown_at: 1800, done_at: 2800 },
      { name: "hands", shown_at: 2800, done_at: 3800 },
    ];
    expect(buildTimeline(input)).toEqual({
      start: 800, end: 3800, duration: 3000,
      segments: [{ kind: "pause", start: 800, end: 3800, long: false }],
    });
    expect(timeAtFraction(buildTimeline(input), 0.5)).toBe(2300);
  });

  it("не теряет конец перекрывающихся штрихов, позднее действие и мгновенное касание", () => {
    const input = tiny();
    input.phases = [{ name: "numbers", shown_at: 1000 }];
    input.strokes = [
      { phase: "numbers", undone: true, points: [[0, 0, 1200, 0.5], [1, 1, 5000, 0.5]] },
      { phase: "numbers", undone: false, points: [[2, 2, 2400, 0.5]] },
    ];
    input.events = [];
    const timeline = buildTimeline(input);
    expect(timeline.end).toBe(5000);
    expect(timeline.segments.map(({ kind, start, end }) => [kind, start, end])).toEqual([
      ["pause", 1000, 1200], ["ink", 1200, 5000], ["ink", 2400, 2400],
    ]);
    input.events = [{ type: "clear", phase: "numbers", t: 9000 }];
    const withEvent = buildTimeline(input);
    expect(withEvent.end).toBe(9000);
    expect(withEvent.segments.at(-1)).toEqual({ kind: "pause", start: 5000, end: 9000, long: true });
  });

  it("поддерживает отсутствие этапов, штрихов и событий и запись без отметок этапов", () => {
    const input = { ...tiny(), phases: [], events: [] };
    expect(buildTimeline({ ...input, strokes: [] })).toEqual({ start: 0, end: 0, duration: 0, segments: [] });
    expect(buildTimeline(input)).toMatchObject({ start: 200, end: 5400, duration: 5200 });
  });
});

describe("точки штрихов к моменту t", () => {
  it("показывает только точки с временем ≤ t и обрезает частично нарисованный штрих", () => {
    const strokes = prepareStrokes(tiny().strokes);
    expect(strokes.map((s) => pointCountAt(s, 100))).toEqual([0, 0, 0]);
    expect(strokes.map((s) => pointCountAt(s, 300))).toEqual([1, 0, 0]);
    expect(strokes[0]).toMatchObject({ svgPoints: "0,0 10,10", pointEnds: [3, 9], stroke: { undone: false } });
    expect(strokes.map((s) => pointCountAt(s, 1550))).toEqual([2, 1, 0]);
    expect(strokes[1]).toMatchObject({ svgPoints: "5,5 6,6", pointEnds: [3, 7], stroke: { undone: true } });
    expect(strokes.map((s) => pointCountAt(s, 10_000))).toEqual([2, 2, 2]);
  });

  it("учитывает все точки с одинаковым временем и не возвращает пустые штрихи", () => {
    const stroke = tiny().strokes[0]!;
    const [prepared] = prepareStrokes([
      { ...stroke, points: [] },
      { ...stroke, points: [[1, 2, 100, 0.5], [3, 4, 100, 0.5], [5, 6, 200, 0.5]] },
    ]);
    expect(prepared).toBeDefined();
    expect(pointCountAt(prepared!, 100)).toBe(2);
    expect(pointCountAt(prepared!, 199)).toBe(2);
    expect(pointCountAt(prepared!, 200)).toBe(3);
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
