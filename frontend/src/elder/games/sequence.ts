import { averageInterval, durationWithinLimits } from "./metricLimits";
import type { Metrics } from "./types";

/**
 * «Повтори порядок» (ТЗ 8.4.1): чистая логика. Длина 2 → успех +1; ошибка → ещё попытка той же длины;
 * две ошибки на одной длине → конец; максимум 9.
 */
export const START_LENGTH = 2;
export const MAX_LENGTH = 9;
export const TILES = 9;
const DOUBLE_TAP_MS = 300;

export interface SequenceState {
  length: number;
  attempt: 1 | 2;
  target: number[];
  input: number[];
  phase: "show" | "input" | "done";
  span: number; // максимальная верно повторённая длина
  errors: number;
  intervals: number[]; // мс между тапами внутри попытки
  firstTapIntervals: number[]; // мс от окончания показа до первого тапа
  readyAt: number;
  lastTapAt: number | null;
}

export type SequenceAction =
  | { type: "show"; target: number[] } // показать новую цепочку текущей длины
  | { type: "ready"; at: number } // показ закончился — ждём тапы
  | { type: "tap"; tile: number; at: number; nextSame?: number[]; nextLonger?: number[] };

export function initialSequence(target: number[] = []): SequenceState {
  return {
    length: START_LENGTH,
    attempt: 1,
    target: target.slice(0, START_LENGTH),
    input: [],
    phase: "show",
    span: 0,
    errors: 0,
    intervals: [],
    firstTapIntervals: [],
    readyAt: 0,
    lastTapAt: null,
  };
}

export function sequenceReducer(state: SequenceState, action: SequenceAction): SequenceState {
  if (state.phase === "done") return state;
  switch (action.type) {
    case "show":
      return { ...state, target: action.target.slice(0, state.length), input: [], phase: "show", lastTapAt: null };
    case "ready":
      return state.phase === "show" && state.target.length === state.length
        ? { ...state, phase: "input", readyAt: action.at, lastTapAt: null }
        : state;
    case "tap": {
      if (state.phase !== "input") return state;
      if (state.lastTapAt != null && state.input.at(-1) === action.tile && action.at - state.lastTapAt < DOUBLE_TAP_MS) return state;
      const timing = state.lastTapAt == null
        ? { firstTapIntervals: [...state.firstTapIntervals, action.at - state.readyAt] }
        : { intervals: [...state.intervals, action.at - state.lastTapAt] };
      const input = [...state.input, action.tile];
      const position = input.length - 1;
      if (state.target[position] !== action.tile) {
        // Ошибка: вторая на этой длине — конец, иначе ещё попытка той же длины.
        const errors = state.errors + 1;
        if (state.attempt === 2) return { ...state, ...timing, input, errors, phase: "done", lastTapAt: action.at };
        const target = (action.nextSame ?? []).slice(0, state.length);
        return { ...state, ...timing, input: [], errors, attempt: 2, phase: "show", target, lastTapAt: null };
      }
      if (input.length < state.target.length) return { ...state, ...timing, input, lastTapAt: action.at };
      // Цепочка повторена верно.
      const span = Math.max(state.span, state.length);
      if (state.length >= MAX_LENGTH) return { ...state, ...timing, input, span, phase: "done", lastTapAt: action.at };
      const target = (action.nextLonger ?? []).slice(0, state.length + 1);
      return { ...state, ...timing, input: [], span, length: state.length + 1, attempt: 1, phase: "show", target, lastTapAt: action.at };
    }
  }
}

/** Случайная цепочка без повтора одной плитки подряд. */
export function randomTarget(length: number, random: () => number = Math.random): number[] {
  const out: number[] = [];
  while (out.length < length) {
    const tile = Math.floor(random() * TILES);
    if (tile !== out[out.length - 1]) out.push(tile);
  }
  return out;
}

export function sequenceMetrics(state: SequenceState, durationMs: number): Metrics["sequence"] {
  // Если обе попытки закончились первым тапом, схема всё равно требует положительный интервал.
  const intervals = state.intervals.length ? state.intervals : state.firstTapIntervals;
  return {
    span: state.span,
    errors: state.errors,
    mean_inter_tap_ms: averageInterval(intervals),
    duration_ms: durationWithinLimits(durationMs),
  };
}
