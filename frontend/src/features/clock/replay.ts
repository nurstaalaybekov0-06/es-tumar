/** Повтор рисования (ТЗ 8.1.10): полоса времени и состояние рисунка в момент t — чистые функции. */
import type { ClockInput, StrokeIn } from "./types";

export const LONG_PAUSE_MS = 3000;
export const REPLAY_SPEEDS = [1, 2, 4] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export interface TimelineSegment {
  kind: "ink" | "pause";
  start: number;
  end: number;
  /** пауза дольше 3 с — подсвечивается */
  long?: boolean;
  /** штрих потом отменили — бледным */
  undone?: boolean;
}

export interface Timeline {
  start: number;
  end: number;
  duration: number;
  segments: TimelineSegment[];
}

function strokeSpan(s: StrokeIn): [number, number] | null {
  const first = s.points[0];
  const last = s.points[s.points.length - 1];
  return first && last ? [first[2], last[2]] : null;
}

/** Отрезки рисования (цветные) и пауз (серые) от показа первого этапа до конца последнего. */
export function buildTimeline(input: ClockInput): Timeline {
  const spans = input.strokes
    .map((s) => ({ span: strokeSpan(s), undone: s.undone }))
    .filter((x): x is { span: [number, number]; undone: boolean } => x.span !== null)
    .sort((a, b) => a.span[0] - b.span[0]);
  const phaseStart = Math.min(...input.phases.map((p) => p.shown_at), spans[0]?.span[0] ?? 0);
  const phaseEnd = Math.max(
    ...input.phases.map((p) => p.done_at ?? p.shown_at),
    spans[spans.length - 1]?.span[1] ?? 0,
  );
  const start = Number.isFinite(phaseStart) ? phaseStart : 0;
  const end = Number.isFinite(phaseEnd) ? Math.max(phaseEnd, start) : start;

  const segments: TimelineSegment[] = [];
  let cursor = start;
  for (const { span, undone } of spans) {
    const [s, e] = span;
    if (s > cursor) segments.push({ kind: "pause", start: cursor, end: s, long: s - cursor > LONG_PAUSE_MS });
    segments.push({ kind: "ink", start: Math.max(s, cursor), end: Math.max(e, s), undone });
    cursor = Math.max(cursor, e);
  }
  if (end > cursor) segments.push({ kind: "pause", start: cursor, end, long: end - cursor > LONG_PAUSE_MS });
  return { start, end, duration: end - start, segments };
}

export interface ReplayStroke {
  points: Array<[number, number]>;
  undone: boolean;
}

/** Что нарисовано к моменту t (мс от начала теста): каждый штрих — точки с временем ≤ t. */
export function strokesAt(input: ClockInput, t: number): ReplayStroke[] {
  const out: ReplayStroke[] = [];
  for (const s of input.strokes) {
    const pts: Array<[number, number]> = [];
    for (const p of s.points) {
      if (p[2] > t) break;
      pts.push([p[0], p[1]]);
    }
    if (pts.length > 0) out.push({ points: pts, undone: s.undone });
  }
  return out;
}

/** Перемотка: доля ширины полосы → время. */
export function timeAtFraction(timeline: Timeline, fraction: number): number {
  const f = Math.min(1, Math.max(0, fraction));
  return timeline.start + f * timeline.duration;
}

/** Шаг анимации: время растёт со скоростью speed и не выходит за конец. */
export function advance(t: number, elapsedMs: number, speed: ReplaySpeed, timeline: Timeline): number {
  return Math.min(timeline.end, t + elapsedMs * speed);
}
