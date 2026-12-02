/**
 * Синтетические следы акселерометра (50 Гц) — для тестов детектора и демо-кнопки «Симулировать падение»
 * (ТЗ 8.9.3, 18). Шум детерминированный, чтобы тесты не плавали.
 */
import { FALL_CONFIG } from "./fallConfig";
import type { MotionSample } from "./fallDetector";

export const SAMPLE_MS = 20;

export class TraceBuilder {
  readonly samples: MotionSample[] = [];
  private t: number;
  private seed = 42;

  constructor(start = 0) {
    this.t = start;
  }

  private noise(amplitude: number): number {
    this.seed = (this.seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return (this.seed / 2_147_483_648 - 0.5) * 2 * amplitude;
  }

  /** Точка с модулем `g` (в g), направленная в основном вдоль z. */
  private push(g: number) {
    const side = this.noise(0.03);
    const z = Math.sqrt(Math.max(0, g * g - 2 * side * side));
    this.samples.push({ t: this.t, ax: side * FALL_CONFIG.gravity, ay: side * FALL_CONFIG.gravity, az: z * FALL_CONFIG.gravity });
    this.t += SAMPLE_MS;
  }

  private each(ms: number, g: (elapsed: number) => number): this {
    for (let elapsed = 0; elapsed < ms; elapsed += SAMPLE_MS) this.push(Math.abs(g(elapsed)));
    return this;
  }

  /** Телефон лежит или в спокойной руке. */
  rest(ms: number, jitter = 0.02): this {
    return this.each(ms, () => 1 + this.noise(jitter));
  }

  /** Ходьба: ~2 шага в секунду, 0.6–1.4 g. */
  walk(ms: number): this {
    return this.each(ms, (e) => 1 + 0.35 * Math.sin((2 * Math.PI * 2 * e) / 1000) + this.noise(0.05));
  }

  /** Тряска 5 Гц: |a| = |1 + amplitude·sin|. */
  shake(ms: number, amplitude: number): this {
    return this.each(ms, (e) => 1 + amplitude * Math.sin((2 * Math.PI * 5 * e) / 1000));
  }

  /** Свободное падение. */
  freeFall(ms: number): this {
    return this.each(ms, () => 0.1 + this.noise(0.05));
  }

  /** Удар с отскоком. */
  impact(peakG: number): this {
    for (const g of [peakG, peakG * 0.6, 1.4, 0.8]) this.push(g);
    return this;
  }

  /** Плавно опустили (торможение ≈ 0.8 g) и легко стукнули о стол. */
  putDown(): this {
    this.each(300, () => 0.8 + this.noise(0.03));
    this.push(1.6);
    this.push(1.1);
    return this;
  }

  /** Время после последней точки. */
  get end(): number {
    return this.t;
  }
}

/** Падение для демо: 1 с покоя, 0.35 с свободного падения, удар 3.4 g, 8 с неподвижности. */
export function demoFallTrace(start = 0): MotionSample[] {
  return new TraceBuilder(start).rest(1_000).freeFall(350).impact(3.4).rest(8_000, 0.01).samples;
}
