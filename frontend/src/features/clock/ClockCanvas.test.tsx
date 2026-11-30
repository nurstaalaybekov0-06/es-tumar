import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ClockCanvas } from "./ClockCanvas";
import { StrokeRecorder } from "./recorder";

function setup() {
  const recorder = new StrokeRecorder({ now: () => 0 });
  const onStrokeEnd = vi.fn();
  render(<ClockCanvas recorder={recorder} version={0} side={300} label="Холст" onStrokeEnd={onStrokeEnd} />);
  const canvas = screen.getByTestId("clock-canvas");
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    left: 0, top: 0, width: 300, height: 300, right: 300, bottom: 300, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect); // prettier-ignore
  return { recorder, canvas, onStrokeEnd };
}

describe("ClockCanvas", () => {
  it("стили холста отключают прокрутку, зум и выделение", () => {
    const { canvas } = setup();
    expect(canvas.style.touchAction).toBe("none");
    expect(canvas.style.userSelect).toBe("none");
    expect(canvas).toHaveAttribute("aria-label", "Холст");
  });

  it("штрих записывается в логических координатах, второй палец игнорируется", () => {
    const { recorder, canvas, onStrokeEnd } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 150, clientY: 75 });
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(canvas, { pointerId: 2 });
    expect(onStrokeEnd).not.toHaveBeenCalled();
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(onStrokeEnd).toHaveBeenCalledTimes(1);
    const { strokes } = recorder.serialize();
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.points.map((p) => [p[0], p[1]])).toEqual([
      [180, 90],
      [360, 360],
    ]);
  });
});
