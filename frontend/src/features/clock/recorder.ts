/**
 * Запись штрихов теста часов (ТЗ 8.1.2–8.1.3) — без DOM, чтобы покрыть тестами.
 * Точка = [x, y, t, p]: логические px, t — целые мс от начала теста, p — давление (0.5, если не поддерживается).
 * Undo и clear не удаляют штрихи, а помечают `undone: true` и пишут событие.
 */
import { LOGICAL_SIZE } from "./geometry";
import { PHASES, type ClockEvent, type ClockInput, type PhaseName, type PhaseTiming, type Point, type StrokeIn } from "./types";

export const MAX_STROKES = 400;
export const MAX_POINTS = 20_000;
const DEFAULT_PRESSURE = 0.5;

export interface PointerSample {
  x: number;
  y: number;
  /** performance.now()-совместимое время события (PointerEvent.timeStamp) */
  time: number;
  pressure?: number;
}

export interface RecorderOptions {
  logicalSize?: number;
  dpr?: number;
  pointerType?: string;
  userAgent?: string;
  now?: () => number;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function normalizePressure(pressure: number | undefined): number {
  return pressure !== undefined && Number.isFinite(pressure) && pressure > 0 && pressure <= 1
    ? round2(pressure)
    : DEFAULT_PRESSURE;
}

export class StrokeRecorder {
  readonly logicalSize: number;
  private readonly dpr: number;
  private readonly pointerType: string | undefined;
  private readonly userAgent: string | undefined;
  private readonly now: () => number;
  private readonly t0: number;
  private readonly strokes: StrokeIn[] = [];
  private readonly events: ClockEvent[] = [];
  private readonly phaseTimings: PhaseTiming[] = [];
  private active: { pointerId: number; stroke: StrokeIn } | null = null;
  private pointCount = 0;
  private phaseIdx = 0;
  /** Время последней активности (мс от начала) — для подсказки после 3 минут бездействия. */
  lastActivity = 0;
  /** Достигнут лимит 400 штрихов / 20 000 точек: новые точки не записываются. */
  limitReached = false;

  constructor(options: RecorderOptions = {}) {
    this.logicalSize = options.logicalSize ?? LOGICAL_SIZE;
    this.dpr = options.dpr ?? 1;
    this.pointerType = options.pointerType;
    this.userAgent = options.userAgent;
    this.now = options.now ?? (() => performance.now());
    this.t0 = this.now();
    this.phaseTimings.push({ name: PHASES[0] as PhaseName, shown_at: 0 });
  }

  get phase(): PhaseName {
    return PHASES[this.phaseIdx] as PhaseName;
  }

  get finished(): boolean {
    return this.phaseIdx >= PHASES.length;
  }

  /** Целые мс от начала теста. */
  elapsed(time: number = this.now()): number {
    return Math.max(0, Math.round(time - this.t0));
  }

  private point(s: PointerSample): Point {
    const size = this.logicalSize;
    return [round2(clamp(s.x, 0, size)), round2(clamp(s.y, 0, size)), this.elapsed(s.time), normalizePressure(s.pressure)];
  }

  private canAddPoints(n: number): boolean {
    if (this.pointCount + n > MAX_POINTS) {
      this.limitReached = true;
      return false;
    }
    return true;
  }

  /** Начало штриха. Рисует только один указатель: если штрих уже идёт, второе касание игнорируется. */
  pointerDown(pointerId: number, sample: PointerSample): boolean {
    if (this.finished || this.active) return false;
    if (this.strokes.length >= MAX_STROKES || !this.canAddPoints(1)) {
      this.limitReached = true;
      return false;
    }
    const stroke: StrokeIn = { phase: this.phase, undone: false, points: [this.point(sample)] };
    this.strokes.push(stroke);
    this.pointCount += 1;
    this.active = { pointerId, stroke };
    this.lastActivity = this.elapsed(sample.time);
    return true;
  }

  /** Точки движения (включая getCoalescedEvents). Возвращает добавленные точки для отрисовки. */
  pointerMove(pointerId: number, samples: PointerSample[]): Point[] {
    if (!this.active || this.active.pointerId !== pointerId || samples.length === 0) return [];
    if (!this.canAddPoints(samples.length)) return [];
    const added = samples.map((s) => this.point(s));
    this.active.stroke.points.push(...added);
    this.pointCount += added.length;
    this.lastActivity = added[added.length - 1]?.[2] ?? this.lastActivity;
    return added;
  }

  /** Конец штриха (pointerup / pointercancel / уход указателя). */
  pointerUp(pointerId: number, sample?: PointerSample): boolean {
    if (!this.active || this.active.pointerId !== pointerId) return false;
    if (sample) this.pointerMove(pointerId, [sample]);
    this.active = null;
    return true;
  }

  get isDrawing(): boolean {
    return this.active !== null;
  }

  activeStrokes(phase: PhaseName = this.phase): StrokeIn[] {
    return this.strokes.filter((s) => s.phase === phase && !s.undone);
  }

  hasStrokes(phase: PhaseName = this.phase): boolean {
    return this.activeStrokes(phase).length > 0;
  }

  /** «Стереть последнее»: последний неотменённый штрих этапа → undone, событие undo. */
  undo(time: number = this.now()): boolean {
    if (this.active || this.finished) return false;
    const last = [...this.strokes].reverse().find((s) => s.phase === this.phase && !s.undone);
    if (!last) return false;
    last.undone = true;
    this.events.push({ type: "undo", phase: this.phase, t: this.elapsed(time) });
    this.lastActivity = this.elapsed(time);
    return true;
  }

  /** «Начать этап заново»: все штрихи этапа → undone, событие clear. */
  clear(time: number = this.now()): boolean {
    if (this.active || this.finished) return false;
    const current = this.activeStrokes();
    if (current.length === 0) return false;
    for (const s of current) s.undone = true;
    this.events.push({ type: "clear", phase: this.phase, t: this.elapsed(time) });
    this.lastActivity = this.elapsed(time);
    return true;
  }

  /** «Готово»: закрыть текущий этап и показать следующий. Возвращает true, если этапы закончились. */
  nextPhase(time: number = this.now()): boolean {
    if (this.finished) return true;
    if (this.active) this.active = null;
    const t = this.elapsed(time);
    const current = this.phaseTimings[this.phaseIdx];
    if (current) current.done_at = Math.max(t, current.shown_at);
    this.phaseIdx += 1;
    const next = PHASES[this.phaseIdx];
    if (next) this.phaseTimings.push({ name: next, shown_at: t + 1 });
    this.lastActivity = t;
    return this.finished;
  }

  /** Все штрихи для отрисовки: только неотменённые. */
  visibleStrokes(): StrokeIn[] {
    return this.strokes.filter((s) => !s.undone);
  }

  serialize(): ClockInput {
    const device: ClockInput["device"] = {};
    if (this.pointerType) device.pointer_type = this.pointerType.slice(0, 32);
    if (this.userAgent) device.user_agent = this.userAgent.slice(0, 512);
    return {
      canvas: { width: this.logicalSize, height: this.logicalSize, dpr: this.dpr },
      device,
      phases: this.phaseTimings.map((p) => ({ ...p })),
      strokes: this.strokes.filter((s) => s.points.length > 0).map((s) => ({ ...s, points: s.points.map((p) => [...p] as Point) })),
      events: this.events.map((e) => ({ ...e })),
    };
  }
}
