import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClockCanvas } from "./ClockCanvas";
import { StrokeRecorder } from "./recorder";
import { useStrokeRecorder } from "./useStrokeRecorder";

function mockContext() {
  const ctx = {
    setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), lineWidth: 0, lineCap: "", lineJoin: "", strokeStyle: "",
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
}

function setRect(canvas: HTMLElement, side: number) {
  return vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, side, side));
}

function setup(side = 300) {
  const ctx = mockContext();
  const recorder = new StrokeRecorder({ now: () => 0 });
  const onStrokeEnd = vi.fn();
  const view = (size: number) => (
    <ClockCanvas recorder={recorder} version={0} side={size} label="Холст" onStrokeEnd={onStrokeEnd} />
  );
  const { rerender, unmount } = render(view(side));
  const canvas = screen.getByRole<HTMLCanvasElement>("img", { name: "Холст" });
  const rect = setRect(canvas, side);
  return { recorder, canvas, onStrokeEnd, ctx, rect, resize: (size: number) => rerender(view(size)), unmount };
}

describe("ClockCanvas", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("стили холста отключают прокрутку, зум и выделение", () => {
    const { canvas } = setup();
    expect(canvas.style.touchAction).toBe("none");
    expect(canvas.style.userSelect).toBe("none");
    expect(canvas).toHaveAttribute("aria-label", "Холст");
  });

  it("штрих записывается в логических координатах, второй палец игнорируется", () => {
    const { recorder, canvas, onStrokeEnd } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "pen", clientX: 150, clientY: 75 });
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "touch", clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 20, clientY: 20 });
    fireEvent.pointerCancel(canvas, { pointerId: 2 });
    fireEvent.lostPointerCapture(canvas, { pointerId: 2 });
    fireEvent.pointerUp(canvas, { pointerId: 2 });
    expect(onStrokeEnd).not.toHaveBeenCalled();
    expect(recorder.activePointerId).toBe(1);
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "pen", clientX: 300, clientY: 300 });
    fireEvent.lostPointerCapture(canvas, { pointerId: 1 });
    expect(onStrokeEnd).toHaveBeenCalledTimes(1);
    const { device, strokes } = recorder.serialize();
    expect(device?.pointer_type).toBe("pen");
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.points.map((p) => [p[0], p[1]])).toEqual([
      [180, 90],
      [360, 360],
    ]);
  });

  it.each([
    ["pointercancel", fireEvent.pointerCancel],
    ["lostpointercapture", fireEvent.lostPointerCapture],
  ] as const)("%s завершает штрих без ложной точки", (_, end) => {
    const { recorder, canvas, onStrokeEnd } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "touch", clientX: 50, clientY: 75 });
    end(canvas, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 10, clientY: 20 });
    expect(recorder.isDrawing).toBe(false);
    expect(recorder.serialize().strokes[0]?.points.map((p) => p.slice(0, 2))).toEqual([[60, 90]]);
    expect(onStrokeEnd).toHaveBeenCalledOnce();
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "touch", clientX: 150, clientY: 75 });
    expect(recorder.activePointerId).toBe(2);
  });

  it("рисует только основной контакт мыши и сохраняет одиночное нажатие", () => {
    const { recorder, canvas, ctx } = setup();
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 2, pointerType: "mouse", clientX: 100, clientY: 100 });
    expect(recorder.isDrawing).toBe(false);
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { pointerId: 1, buttons: 1, pointerType: "mouse", clientX: 110, clientY: 110 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 110, clientY: 110 });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 120, clientY: 120 });
    fireEvent.pointerUp(canvas, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 120, clientY: 120 });
    expect(recorder.serialize().strokes.map((s) => s.points.length)).toEqual([2, 1]);
    expect(ctx.arc).toHaveBeenLastCalledWith(144, 144, 2.4, 0, 2 * Math.PI);
  });

  it("рисует пакет точек и обновляет кнопки после штриха без полной перерисовки", () => {
    const ctx = mockContext();
    function Harness() {
      const { recorder, version, refresh, undo } = useStrokeRecorder();
      return <>
        <ClockCanvas recorder={recorder} version={version} side={300} label="Холст" onStrokeEnd={refresh} />
        <button disabled={!recorder.hasStrokes()} onClick={undo}>Стереть последнее</button>
      </>;
    }
    render(<Harness />);
    const canvas = screen.getByRole("img", { name: "Холст" });
    const undo = screen.getByRole("button");
    const rect = setRect(canvas, 300);
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 100, clientY: 100 });
    const move = new PointerEvent("pointermove", { pointerId: 1, clientX: 250, bubbles: true });
    Object.defineProperty(move, "getCoalescedEvents", { value: () => [
      new PointerEvent("pointermove", { pointerId: 1, clientX: 110, clientY: 110 }),
      new PointerEvent("pointermove", { pointerId: 1, clientX: 120, clientY: 120 }),
    ] });
    fireEvent(canvas, move);
    expect(rect).toHaveBeenCalledTimes(2); // одна геометрия для всего пакета
    expect(ctx.lineTo.mock.calls).toEqual([[132, 132], [144, 144]]);
    expect(ctx.stroke).toHaveBeenCalledOnce();
    expect(undo).toBeDisabled();
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 120, clientY: 120 });
    expect(undo).toBeEnabled();
    expect(ctx.clearRect).toHaveBeenCalledOnce();
    fireEvent.click(undo);
    expect(undo).toBeDisabled();
    expect(ctx.clearRect).toHaveBeenCalledTimes(2);
  });

  it("перерисовывает при смене дробного DPR и размера во время штриха", () => {
    const style = document.createElement("style");
    style.textContent = ".text-ink { color: #111; }";
    document.head.append(style);
    vi.stubGlobal("devicePixelRatio", 1.25);
    const query = new EventTarget();
    vi.stubGlobal("matchMedia", vi.fn(() => query));
    const { recorder, canvas, ctx, rect, resize } = setup(301);
    style.remove();
    expect(canvas.width).toBe(376);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(376 / 360, 0, 0, 376 / 360, 0, 0);
    expect(ctx.lineWidth * 301 / 360).toBeCloseTo(4);
    expect(ctx.strokeStyle).toBe("rgb(17, 17, 17)");
    expect(ctx.lineCap).toBe("round");
    expect(ctx.lineJoin).toBe("round");
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 150.5, clientY: 150.5 });
    act(() => {
      vi.stubGlobal("devicePixelRatio", 2);
      query.dispatchEvent(new Event("change"));
    });
    expect(canvas.width).toBe(602);
    resize(240);
    rect.mockReturnValue(new DOMRect(0, 0, 240, 240));
    expect(canvas.height).toBe(480);
    ctx.moveTo.mockClear();
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 180, clientY: 120 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 180, clientY: 120 });
    const input = recorder.serialize();
    expect(input.canvas).toMatchObject({ width: 360, height: 360 });
    expect(input.strokes[0]?.points.map((p) => p.slice(0, 2))).toEqual([[180, 180], [270, 180]]);
    expect(ctx.moveTo).toHaveBeenCalledExactlyOnceWith(180, 180);
  });

  it("освобождает активный указатель при размонтировании", () => {
    const { canvas, recorder, unmount } = setup();
    const release = vi.fn();
    Object.assign(canvas, {
      setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: release,
    });
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 150, clientY: 75 });
    unmount();
    expect(recorder.isDrawing).toBe(false);
    expect(release).toHaveBeenCalledExactlyOnceWith(1);
  });
});
