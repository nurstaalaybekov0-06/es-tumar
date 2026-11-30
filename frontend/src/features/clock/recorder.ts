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
  private pointerType: string | undefined;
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

  constructor(options: RecorderOptions = {}) {
    this.logicalSize = options.logicalSize ?? LOGICAL_SIZE;
    this.dpr = options.dpr ?? 1;
    this.pointerType = options.pointerType;
    this.userAgent = options.userAgent;
    this.now = options.now ?? (() => performance.now());
    this.t0 = this.now();
    this.phaseTimings.push({ name: this.phase, shown_at: 0 });
  }

  get phase(): PhaseName {
    return this.phaseTimings.at(-1)?.name ?? PHASES[0];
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
    return [
      round2(clamp(s.x, 0, size)),
      round2(clamp(s.y, 0, size)),
      Math.max(this.lastActivity, this.elapsed(s.time)),
      normalizePressure(s.pressure),
    ];
  }

  private appendPoint(stroke: StrokeIn, point: Point): void {
    stroke.points.push(point);
    this.pointCount += 1;
    this.lastActivity = point[2];
  }

  /** Достигнут лимит точек или завершён последний разрешённый штрих. */
  get limitReached(): boolean {
    return this.pointCount === MAX_POINTS || (this.strokes.length === MAX_STROKES && !this.active);
  }

  /** Начало штриха. Рисует только один указатель: если штрих уже идёт, второе касание игнорируется. */
  pointerDown(pointerId: number, sample: PointerSample, pointerType?: string): Point | null {
    if (this.finished || this.active || this.limitReached) return null;
    const stroke: StrokeIn = { phase: this.phase, undone: false, points: [] };
    const point = this.point(sample);
    this.strokes.push(stroke);
    this.appendPoint(stroke, point);
    this.active = { pointerId, stroke };
    if (pointerType) this.pointerType ||= pointerType;
    return point;
  }

  /** Точки движения (включая getCoalescedEvents). Возвращает добавленные точки для отрисовки. */
  pointerMove(pointerId: number, samples: readonly PointerSample[]): Point[] {
    if (!this.active || this.active.pointerId !== pointerId) return [];
    const { stroke } = this.active;
    const added: Point[] = [];
    for (const sample of samples) {
      if (this.pointCount === MAX_POINTS) break;
      const point = this.point(sample);
      this.appendPoint(stroke, point);
      added.push(point);
    }
    return added;
  }

  /** Конец штриха. Для обычного pointerup сохраняет конечную позицию, если она изменилась. */
  pointerUp(pointerId: number, sample?: PointerSample): { endpoint: Point | null } | null {
    if (!this.active || this.active.pointerId !== pointerId) return null;
    const { stroke } = this.active;
    const last = this.activePoint;
    let endpoint: Point | null = null;
    if (sample && this.pointCount < MAX_POINTS) {
      const point = this.point(sample);
      if (point[0] !== last?.[0] || point[1] !== last?.[1]) {
        this.appendPoint(stroke, point);
        endpoint = point;
      }
    }
    this.lastActivity = Math.max(this.lastActivity, this.elapsed(sample?.time));
    this.active = null;
    return { endpoint };
  }

  get activePointerId(): number | null {
    return this.active?.pointerId ?? null;
  }

  get activePoint(): Point | undefined {
    return this.active?.stroke.points.at(-1);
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
    this.lastActivity = Math.max(this.lastActivity, this.elapsed(time));
    this.events.push({ type: "undo", phase: this.phase, t: this.lastActivity });
    return true;
  }

  /** «Начать этап заново»: все штрихи этапа → undone, событие clear. */
  clear(time: number = this.now()): boolean {
    if (this.active || this.finished) return false;
    const current = this.activeStrokes();
    if (current.length === 0) return false;
    for (const s of current) s.undone = true;
    this.lastActivity = Math.max(this.lastActivity, this.elapsed(time));
    this.events.push({ type: "clear", phase: this.phase, t: this.lastActivity });
    return true;
  }

  /** «Готово»: закрыть текущий этап и показать следующий. Возвращает true, если этапы закончились. */
  nextPhase(time: number = this.now()): boolean {
    if (this.finished) return true;
    const t = Math.max(this.lastActivity, this.elapsed(time));
    this.active = null;
    const current = this.phaseTimings.at(-1);
    if (current) current.done_at = t;
    this.phaseIdx += 1;
    const next = PHASES[this.phaseIdx];
    if (next) this.phaseTimings.push({ name: next, shown_at: t });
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
      strokes: this.strokes.map((s) => ({ ...s, points: s.points.map((p): Point => [...p]) })),
      events: this.events.map((e) => ({ ...e })),
    };
  }
}
