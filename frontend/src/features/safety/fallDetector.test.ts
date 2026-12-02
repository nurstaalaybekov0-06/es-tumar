import { describe, expect, it } from "vitest";

import { FALL_CONFIG } from "./fallConfig";
import { createFallDetector, type FallEvent, magnitudeG, type MotionSample } from "./fallDetector";
import { demoFallTrace, TraceBuilder } from "./fallTraces";

function run(samples: MotionSample[]): FallEvent[] {
  const detector = createFallDetector();
  return samples.flatMap((sample) => {
    const event = detector.push(sample);
    return event ? [event] : [];
  });
}

describe("детектор падения на синтетических следах (ТЗ 8.9.3, 15.2)", () => {
  it("модуль ускорения в g", () => {
    expect(magnitudeG({ t: 0, ax: 0, ay: 0, az: 9.81 })).toBeCloseTo(1, 6);
    expect(magnitudeG({ t: 0, ax: 3 * 9.81, ay: 4 * 9.81, az: 0 })).toBeCloseTo(5, 6);
  });

  it("падение: свободное падение → удар → неподвижность — одно срабатывание с пиком", () => {
    const trace = new TraceBuilder().walk(3_000).freeFall(300).impact(3.2).rest(8_000, 0.01);
    const events = run(trace.samples);
    expect(events).toHaveLength(1);
    expect(events[0]!.peakG).toBeCloseTo(3.2, 1);
    // Сработало не раньше конца окна неподвижности.
    expect(events[0]!.at).toBe(3_000 + 300);
  });

  it("телефон в кармане: без свободного падения удар > 3 g и неподвижность — срабатывание", () => {
    expect(run(new TraceBuilder().walk(2_000).impact(3.5).rest(8_000, 0.01).samples)).toHaveLength(1);
    // Без свободного падения удара 2.8 g мало.
    expect(run(new TraceBuilder().walk(2_000).impact(2.8).rest(8_000, 0.01).samples)).toEqual([]);
  });

  it("удар позже 1 с после свободного падения — нужен порог без падения (3 g)", () => {
    const late = new TraceBuilder().freeFall(200).rest(1_000).impact(2.8).rest(8_000, 0.01);
    expect(run(late.samples)).toEqual([]);
  });

  it("свободное падение короче 80 мс — не падение", () => {
    expect(run(new TraceBuilder().rest(500).freeFall(60).impact(2.8).rest(8_000, 0.01).samples)).toEqual([]);
  });

  it("ходьба — нет срабатывания", () => {
    expect(run(new TraceBuilder().walk(60_000).samples)).toEqual([]);
  });

  it("тряска — нет срабатывания, даже с пиками больше 3 g", () => {
    expect(run(new TraceBuilder().rest(500).shake(10_000, 1.6).rest(2_000).samples)).toEqual([]);
    expect(run(new TraceBuilder().rest(500).shake(10_000, 2.5).walk(5_000).samples)).toEqual([]);
  });

  it("телефон положили на стол — нет срабатывания", () => {
    expect(run(new TraceBuilder().walk(2_000).putDown().rest(20_000, 0.005).samples)).toEqual([]);
  });

  it("телефон подняли после удара — движение в окне неподвижности, тревоги нет", () => {
    const trace = new TraceBuilder().walk(2_000).freeFall(300).impact(3.5).rest(1_500).walk(8_000);
    expect(run(trace.samples)).toEqual([]);
  });

  it("неподвижность не доказана без точек (датчик уснул) — тревоги нет", () => {
    const trace = new TraceBuilder().freeFall(300).impact(3.5);
    const detector = createFallDetector();
    for (const sample of trace.samples) detector.push(sample);
    expect(detector.push({ t: trace.end + 10_000, ax: 0, ay: 0, az: 9.81 })).toBeNull();
  });

  it("повторно — не раньше чем через 60 с", () => {
    const fall = (b: TraceBuilder) => b.freeFall(300).impact(3.4).rest(8_000, 0.01);
    const soon = fall(fall(new TraceBuilder()).rest(20_000));
    expect(run(soon.samples)).toHaveLength(1);
    const later = fall(fall(new TraceBuilder()).rest(FALL_CONFIG.cooldownMs));
    expect(run(later.samples)).toHaveLength(2);
  });

  it("демо-след срабатывает на том же детекторе", () => {
    const events = run(demoFallTrace());
    expect(events).toHaveLength(1);
    expect(events[0]!.peakG).toBeCloseTo(3.4, 1);
  });
});
