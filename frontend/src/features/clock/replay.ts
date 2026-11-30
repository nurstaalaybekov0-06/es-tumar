/** Повтор рисования (ТЗ 8.1.10): полоса времени и состояние рисунка в момент t — чистые функции. */
import type { ClockInput, StrokeIn } from "./types";
import { LONG_PAUSE_MS } from "./config";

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
  const phases = input.phases ?? [];
  const events = input.events ?? [];
  const firstActivity = Math.min(spans[0]?.span[0] ?? Infinity, ...events.map((e) => e.t));
  const start = phases.length > 0
    ? Math.min(...phases.map((p) => p.shown_at))
    : Number.isFinite(firstActivity) ? firstActivity : 0;
  const end = Math.max(
    start,
    ...phases.map((p) => p.done_at ?? p.shown_at),
    ...spans.map(({ span }) => span[1]),
    ...events.map((e) => e.t),
  );

  const segments: TimelineSegment[] = [];
  let cursor = start;
  for (const { span, undone } of spans) {
    const from = Math.max(start, span[0]);
    const to = span[1];
    if (to < from) continue;
    if (from > cursor) segments.push({ kind: "pause", start: cursor, end: from, long: from - cursor > LONG_PAUSE_MS });
    // Записи из API могут пересекаться. Пауза начинается после окончания всех текущих штрихов.
    segments.push({ kind: "ink", start: from, end: to, undone });
    cursor = Math.max(cursor, to);
  }
  if (end > cursor) segments.push({ kind: "pause", start: cursor, end, long: end - cursor > LONG_PAUSE_MS });
  return { start, end, duration: end - start, segments };
}

interface ReplayStroke {
  stroke: StrokeIn;
  svgPoints: string;
  /** Смещение конца каждой точки в строке SVG. */
  pointEnds: number[];
}

/** Собираем координаты для SVG один раз на запись, включая длинные завершённые штрихи. */
export function prepareStrokes(strokes: StrokeIn[]): ReplayStroke[] {
  return strokes.filter((s) => s.points.length > 0).map((stroke) => {
    let offset = 0;
    const pointEnds: number[] = [];
    const coords = stroke.points.map(([x, y]) => {
      const coord = `${x},${y}`;
      offset += coord.length;
      pointEnds.push(offset);
      offset += 1; // пробел перед следующей точкой
      return coord;
    });
    return { stroke, svgPoints: coords.join(" "), pointEnds };
  });
}

/** Число точек к моменту t, включая все точки с одинаковой отметкой времени. */
export function pointCountAt({ stroke }: ReplayStroke, t: number): number {
  const { points } = stroke;
  if (t < points[0]![2]) return 0;
  if (t >= points[points.length - 1]![2]) return points.length;
  let lo = 1;
  let hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid]![2] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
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
