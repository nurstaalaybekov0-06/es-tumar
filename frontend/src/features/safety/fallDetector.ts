/**
 * Детектор падения (ТЗ 8.9.3) — автомат без DOM: на вход точки акселерометра `{t, ax, ay, az}` (мс, м/с²).
 *
 * 1. Свободное падение: |a| < 0.4 g непрерывно ≥ 80 мс.
 * 2. Удар: в течение 1 с от начала свободного падения пик |a| > 2.5 g;
 *    без свободного падения (телефон в кармане) — пик > 3.0 g.
 * 3. Неподвижность: в окне 2–7 с после удара стандартное отклонение |a| < 0.15 g.
 * 4. → событие `fall_suspected`; повторно — не раньше чем через 60 с.
 */
import { FALL_CONFIG, type FallConfig } from "./fallConfig";

export interface MotionSample {
  t: number;
  ax: number;
  ay: number;
  az: number;
}

export interface FallEvent {
  /** Время удара (мс, та же шкала, что у точек). */
  at: number;
  /** Пик ускорения при ударе, g. */
  peakG: number;
}

type State =
  | { phase: "idle" }
  | { phase: "impact"; impactAt: number; peakG: number; still: number[] };

export interface FallDetector {
  push(sample: MotionSample): FallEvent | null;
  reset(): void;
}

function std(values: number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
}

export function magnitudeG(sample: MotionSample, gravity = FALL_CONFIG.gravity): number {
  return Math.hypot(sample.ax, sample.ay, sample.az) / gravity;
}

export function createFallDetector(config: FallConfig = FALL_CONFIG): FallDetector {
  let state: State = { phase: "idle" };
  let belowSince: number | null = null; // начало текущего участка |a| < порога
  let freeFallAt: number | null = null; // начало подтверждённого свободного падения
  let lastFiredAt: number | null = null;

  function reset() {
    state = { phase: "idle" };
    belowSince = null;
    freeFallAt = null;
  }

  function push(sample: MotionSample): FallEvent | null {
    const g = magnitudeG(sample, config.gravity);
    const { t } = sample;

    if (state.phase === "impact") {
      const since = t - state.impactAt;
      if (since < config.stillFromMs) {
        state.peakG = Math.max(state.peakG, g); // удар бывает с отскоком
        return null;
      }
      if (since <= config.stillToMs) {
        state.still.push(g);
        return null;
      }
      const { impactAt, peakG, still } = state;
      reset();
      const lying = still.length >= config.stillMinSamples && std(still) < config.stillStdG;
      if (!lying) return null;
      lastFiredAt = t;
      return { at: impactAt, peakG };
    }

    if (lastFiredAt !== null && t - lastFiredAt < config.cooldownMs) return null;

    if (g < config.freeFallG) {
      belowSince ??= t;
      if (freeFallAt === null && t - belowSince >= config.freeFallMinMs) freeFallAt = belowSince;
      return null;
    }
    belowSince = null;
    if (freeFallAt !== null && t - freeFallAt > config.impactWindowMs) freeFallAt = null;

    const threshold = freeFallAt !== null ? config.impactG : config.impactWithoutFreeFallG;
    if (g > threshold) {
      state = { phase: "impact", impactAt: t, peakG: g, still: [] };
      freeFallAt = null;
    }
    return null;
  }

  return { push, reset };
}
