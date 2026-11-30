import { useLayoutEffect, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { LINE_WIDTH_CSS, toLogical } from "./geometry";
import type { PointerSample, StrokeRecorder } from "./recorder";
import type { Point } from "./types";

const CANVAS_STYLE: CSSProperties = {
  touchAction: "none",
  userSelect: "none",
  WebkitUserSelect: "none",
  WebkitTouchCallout: "none",
  overscrollBehavior: "none",
  display: "block",
};

interface Props {
  recorder: StrokeRecorder;
  /** Увеличивается после undo / clear / смены этапа — полная перерисовка. */
  version: number;
  /** Сторона холста в CSS px (canvasSide). */
  side: number;
  label: string;
  onStrokeEnd?: () => void;
}

function sample(e: PointerEvent | ReactPointerEvent, rect: DOMRect, size: number): PointerSample | null {
  const p = toLogical(e.clientX, e.clientY, rect, size, size);
  return p ? { ...p, time: e.timeStamp, pressure: e.pressure } : null;
}

function currentDpr(): number {
  return window.devicePixelRatio || 1;
}

function subscribeDpr(onChange: () => void): () => void {
  let query: MediaQueryList | undefined;
  const watchResolution = () => {
    query?.removeEventListener("change", watchResolution);
    query = window.matchMedia?.(`(resolution: ${currentDpr()}dppx)`);
    query?.addEventListener("change", watchResolution);
    onChange();
  };
  watchResolution();
  window.addEventListener("resize", onChange);
  return () => {
    query?.removeEventListener("change", watchResolution);
    window.removeEventListener("resize", onChange);
  };
}

function drawDot(ctx: CanvasRenderingContext2D, point: Point): void {
  ctx.beginPath();
  ctx.arc(point[0], point[1], ctx.lineWidth / 2, 0, 2 * Math.PI);
  ctx.fill();
}

function drawSegment(ctx: CanvasRenderingContext2D, start: Point, points: readonly Point[], offset = 0): void {
  if (points.length <= offset) return;
  ctx.beginPath();
  ctx.moveTo(start[0], start[1]);
  for (let i = offset; i < points.length; i += 1) {
    const [x, y] = points[i]!;
    ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/** Квадратный холст рисования (ТЗ 8.1.2): Pointer Events, один указатель, логические координаты, DPR. */
export function ClockCanvas({ recorder, version, side, label, onStrokeEnd }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contextRef = useRef<CanvasRenderingContext2D | null>(null);
  const size = recorder.logicalSize;
  const dpr = useSyncExternalStore(subscribeDpr, currentDpr, () => 1);

  // Полная перерисовка: смена размера, undo, clear, новый этап.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pixels = Math.round(side * dpr);
    if (canvas.width !== pixels) canvas.width = pixels;
    if (canvas.height !== pixels) canvas.height = pixels;
    const ctx = (contextRef.current = canvas.getContext("2d"));
    if (!ctx || side <= 0) return;
    ctx.setTransform(canvas.width / size, 0, 0, canvas.height / size, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const ink = getComputedStyle(canvas).color;
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.lineWidth = (LINE_WIDTH_CSS * size) / side;
    for (const { points } of recorder.visibleStrokes()) {
      const first = points[0];
      if (!first) continue;
      drawDot(ctx, first);
      drawSegment(ctx, first, points, 1);
    }
  }, [recorder, version, side, size, dpr]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      const id = recorder.activePointerId;
      if (id === null) return;
      recorder.pointerUp(id);
      if (canvas?.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
    };
  }, [recorder]);

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || recorder.activePointerId !== null || recorder.limitReached) return;
    e.preventDefault();
    const canvas = e.currentTarget;
    const s = sample(e, canvas.getBoundingClientRect(), size);
    const first = s && recorder.pointerDown(e.pointerId, s, e.pointerType);
    if (!first) return;
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error;
    }
    const ctx = contextRef.current;
    if (ctx) drawDot(ctx, first);
  };

  const finish = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== recorder.activePointerId) return;
    const last = recorder.activePoint;
    const end = e.type === "pointerup" ? sample(e, e.currentTarget.getBoundingClientRect(), size) : null;
    const result = recorder.pointerUp(e.pointerId, end ?? undefined);
    if (!result) return;
    const ctx = contextRef.current;
    if (ctx && last && result.endpoint) drawSegment(ctx, last, [result.endpoint]);
    onStrokeEnd?.();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== recorder.activePointerId || recorder.limitReached) return;
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      finish(e);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const native = e.nativeEvent;
    const events = native.getCoalescedEvents?.();
    const samples = (events?.length ? events : [native])
      .map((ev) => sample(ev, rect, size))
      .filter((s): s is PointerSample => s !== null);
    const last = recorder.activePoint;
    const added = recorder.pointerMove(e.pointerId, samples);
    const ctx = contextRef.current;
    if (ctx && last) drawSegment(ctx, last, added);
  };

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      data-testid="clock-canvas"
      className="rounded-lg bg-paper text-ink ring-2 ring-control-line"
      style={{ ...CANVAS_STYLE, width: side, height: side }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onPointerLeave={(e) => {
        if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) finish(e);
      }}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
