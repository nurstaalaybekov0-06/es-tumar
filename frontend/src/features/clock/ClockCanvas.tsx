import { useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";

import { LINE_WIDTH_CSS, toLogical } from "./geometry";
import type { PointerSample, StrokeRecorder } from "./recorder";
import type { Point } from "./types";

const INK = "#111111";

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

/** Квадратный холст рисования (ТЗ 8.1.2): Pointer Events, один указатель, логические координаты, DPR. */
export function ClockCanvas({ recorder, version, side, label, onStrokeEnd }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastPoint = useRef<Point | null>(null);
  const size = recorder.logicalSize;

  const context = () => canvasRef.current?.getContext("2d") ?? null;

  // Полная перерисовка: смена размера, undo, clear, новый этап.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(side * dpr);
    canvas.height = Math.round(side * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = (side * dpr) / size;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = (LINE_WIDTH_CSS * size) / side;
    for (const stroke of recorder.visibleStrokes()) {
      const pts = stroke.points;
      const first = pts[0];
      if (!first) continue;
      ctx.beginPath();
      ctx.moveTo(first[0], first[1]);
      if (pts.length === 1) ctx.lineTo(first[0] + 0.01, first[1]);
      for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    }
  }, [recorder, version, side, size]);

  const drawSegment = (points: Point[]) => {
    const ctx = context();
    if (!ctx || points.length === 0) return;
    ctx.beginPath();
    const start = lastPoint.current ?? points[0];
    if (!start) return;
    ctx.moveTo(start[0], start[1]);
    for (const p of points) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
    lastPoint.current = points[points.length - 1] ?? lastPoint.current;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const s = sample(e, rect, size);
    if (!s || !recorder.pointerDown(e.pointerId, s)) return; // второй палец, ладонь — игнорируем
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const stroke = recorder.visibleStrokes().at(-1);
    const first = stroke?.points[0];
    lastPoint.current = first ?? null;
    if (first) drawSegment([first]);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!recorder.isDrawing) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const native = e.nativeEvent;
    const events = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
    const samples = (events.length > 0 ? events : [native])
      .map((ev) => sample(ev, rect, size))
      .filter((s): s is PointerSample => s !== null);
    drawSegment(recorder.pointerMove(e.pointerId, samples));
  };

  const finish = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (recorder.pointerUp(e.pointerId)) {
      lastPoint.current = null;
      onStrokeEnd?.();
    }
  };

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={label}
      data-testid="clock-canvas"
      width={side}
      height={side}
      className="rounded-lg border-2 border-line bg-paper"
      style={{ ...CANVAS_STYLE, width: side, height: side }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
