import { describe, expect, it } from "vitest";

import { MAX_POINTS, MAX_STROKES, normalizePressure, StrokeRecorder } from "./recorder";

function clock(start = 1000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
      return now;
    },
    at: (ms: number) => start + ms,
  };
}

function drawLine(rec: StrokeRecorder, pointerId: number, t0: number, from: [number, number], to: [number, number]) {
  rec.pointerDown(pointerId, { x: from[0], y: from[1], time: t0, pressure: 0.6 });
  rec.pointerMove(pointerId, [{ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2, time: t0 + 16.4 }]);
  rec.pointerUp(pointerId, { x: to[0], y: to[1], time: t0 + 32.7 });
}

describe("StrokeRecorder (ТЗ 8.1.3)", () => {
  it("точка [x, y, t, p]: целые мс от начала теста, давление 0.5 без поддержки", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    rec.pointerDown(1, { x: 180.5555, y: 40.2, time: c.at(812.4), pressure: 0 });
    rec.pointerMove(1, [{ x: 181, y: 40.1, time: c.at(828.6), pressure: 0.42 }]);
    rec.pointerUp(1);
    const [stroke] = rec.serialize().strokes;
    expect(stroke?.points).toEqual([
      [180.56, 40.2, 812, 0.5],
      [181, 40.1, 829, 0.42],
    ]);
    expect(stroke?.points.every((p) => Number.isInteger(p[2]))).toBe(true);
  });

  it("рисует только один указатель: второе касание (ладонь, палец) игнорируется", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    expect(rec.pointerDown(1, { x: 10, y: 10, time: c.at(100) }, "pen")).toEqual([10, 10, 100, 0.5]);
    expect(rec.pointerDown(2, { x: 50, y: 50, time: c.at(110) }, "touch")).toBeNull();
    expect(rec.pointerMove(2, [{ x: 60, y: 60, time: c.at(120) }])).toEqual([]);
    rec.pointerMove(1, [{ x: 20, y: 20, time: c.at(130) }]);
    expect(rec.pointerUp(2)).toBeNull();
    expect(rec.pointerUp(1)).toEqual({ endpoint: null });
    const { strokes } = rec.serialize();
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.points.map((p) => [p[0], p[1]])).toEqual([
      [10, 10],
      [20, 20],
    ]);
    // после отпускания первого пальца можно рисовать другим указателем
    expect(rec.pointerDown(2, { x: 30, y: 30, time: c.at(200) }, "touch")).toEqual([30, 30, 200, 0.5]);
    expect(rec.serialize().device?.pointer_type).toBe("pen");
  });

  it("undo помечает последний штрих этапа undone и пишет событие, штрих не удаляется", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    drawLine(rec, 1, c.at(100), [0, 0], [10, 10]);
    drawLine(rec, 1, c.at(500), [20, 20], [30, 30]);
    c.advance(30_211);
    expect(rec.undo()).toBe(true);
    const data = rec.serialize();
    expect(data.strokes.map((s) => s.undone)).toEqual([false, true]);
    expect(data.events).toEqual([{ type: "undo", phase: "contour", t: 30_211 }]);
    expect(rec.visibleStrokes()).toHaveLength(1);
  });

  it("clear помечает все штрихи текущего этапа, штрихи других этапов не трогает", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    drawLine(rec, 1, c.at(100), [0, 0], [10, 10]);
    c.advance(1000);
    rec.nextPhase();
    drawLine(rec, 1, c.at(2000), [0, 0], [5, 5]);
    drawLine(rec, 1, c.at(2500), [6, 6], [9, 9]);
    c.advance(4000);
    expect(rec.clear()).toBe(true);
    const data = rec.serialize();
    expect(data.strokes.map((s) => [s.phase, s.undone])).toEqual([
      ["contour", false],
      ["numbers", true],
      ["numbers", true],
    ]);
    expect(data.events).toEqual([{ type: "clear", phase: "numbers", t: 5000 }]);
    expect(rec.hasStrokes()).toBe(false);
    expect(rec.clear()).toBe(false); // нечего очищать — события нет
    expect(rec.undo()).toBe(false);
    expect(rec.serialize().events).toHaveLength(1);
  });

  it("этапы contour → numbers → hands с shown_at / done_at", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    expect(rec.phase).toBe("contour");
    c.advance(7400);
    expect(rec.nextPhase()).toBe(false);
    expect(rec.phase).toBe("numbers");
    c.advance(53_500);
    rec.nextPhase();
    expect(rec.phase).toBe("hands");
    c.advance(19_400);
    expect(rec.nextPhase()).toBe(true);
    expect(rec.finished).toBe(true);
    expect(rec.serialize().phases).toEqual([
      { name: "contour", shown_at: 0, done_at: 7400 },
      { name: "numbers", shown_at: 7400, done_at: 60_900 },
      { name: "hands", shown_at: 60_900, done_at: 80_300 },
    ]);
    expect(rec.pointerDown(1, { x: 1, y: 1, time: c.now() })).toBeNull(); // после теста не рисуем
  });

  it("отложенные точки не нарушают порядок времени и границы этапа", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    rec.nextPhase(c.at(100));
    rec.pointerDown(1, { x: 0, y: 0, time: c.at(90) });
    rec.pointerMove(1, [{ x: 1, y: 1, time: c.at(110) }, { x: 2, y: 2, time: c.at(105) }]);
    rec.pointerUp(1, { x: 3, y: 3, time: c.at(105) });
    rec.nextPhase(c.at(105));
    expect(rec.serialize().strokes[0]?.points.map((p) => p[2])).toEqual([100, 110, 110, 110]);
    expect(rec.serialize().phases.slice(1)).toEqual([
      { name: "numbers", shown_at: 100, done_at: 110 },
      { name: "hands", shown_at: 110 },
    ]);
  });

  it("сериализация совпадает с форматом ТЗ 8.1.3", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now, dpr: 3, pointerType: "touch", userAgent: "UA/1" });
    drawLine(rec, 1, c.at(812), [180.5, 40.2], [181, 40.1]);
    const data = rec.serialize();
    expect(Object.keys(data).sort()).toEqual(["canvas", "device", "events", "phases", "strokes"]);
    expect(data.canvas).toEqual({ width: 360, height: 360, dpr: 3 });
    expect(data.device).toEqual({ pointer_type: "touch", user_agent: "UA/1" });
    expect(data.strokes[0]).toMatchObject({ phase: "contour", undone: false });
    expect(data.strokes[0]?.points[0]).toHaveLength(4);
    // копия: изменения сериализованных данных не портят рекордер
    data.strokes[0]!.points[0]![0] = -1;
    data.phases[0]!.shown_at = -1;
    expect(rec.serialize().strokes[0]?.points[0]?.[0]).toBe(180.5);
    expect(rec.serialize().phases[0]?.shown_at).toBe(0);
  });

  it("координаты за пределами холста прижимаются к границам", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    rec.pointerDown(1, { x: -5, y: 400, time: c.at(1) });
    rec.pointerUp(1);
    expect(rec.serialize().strokes[0]?.points[0]?.slice(0, 2)).toEqual([0, 360]);
  });

  it("лимит 400 штрихов: дальше штрихи не записываются", () => {
    const c = clock();
    const rec = new StrokeRecorder({ now: c.now });
    for (let i = 0; i < MAX_STROKES; i += 1) {
      rec.pointerDown(1, { x: 1, y: 1, time: c.at(i) });
      rec.pointerUp(1);
    }
    expect(rec.serialize().strokes).toHaveLength(MAX_STROKES);
    expect(rec.limitReached).toBe(true);
    expect(rec.undo()).toBe(true);
    expect(rec.pointerDown(1, { x: 1, y: 1, time: c.at(MAX_STROKES) })).toBeNull();
  });

  it("лимит 20 000 точек сохраняет начало пакета и учитывает отменённые штрихи", () => {
    const rec = new StrokeRecorder({ now: () => 0 });
    const sample = { x: 1, y: 1, time: 1 };
    rec.pointerDown(1, sample);
    rec.pointerMove(1, Array.from({ length: MAX_POINTS - 2 }, () => sample));
    const added = rec.pointerMove(1, [{ ...sample, x: 2 }, { ...sample, x: 3 }]);
    expect(added).toEqual([[2, 1, 1, 0.5]]);
    expect(rec.limitReached).toBe(true);
    expect(rec.pointerUp(1, { ...sample, x: 4 })).toEqual({ endpoint: null });
    expect(rec.clear()).toBe(true);
    expect(rec.pointerDown(1, sample)).toBeNull();
    const [stroke] = rec.serialize().strokes;
    expect(stroke?.points).toHaveLength(MAX_POINTS);
    expect(stroke?.undone).toBe(true);
  });

  it("normalizePressure", () => {
    expect(normalizePressure(undefined)).toBe(0.5);
    expect(normalizePressure(0)).toBe(0.5);
    expect(normalizePressure(Number.NaN)).toBe(0.5);
    expect(normalizePressure(0.734)).toBe(0.73);
    expect(normalizePressure(1)).toBe(1);
  });
});
