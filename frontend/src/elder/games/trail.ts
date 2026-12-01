/**
 * «Соедини по порядку» (ТЗ 8.4.3): 12 кругов 1–12, тапать по порядку; неверный тап — ошибка.
 * Раскладки — 10 заранее сгенерированных (`scripts/gen-trail-layouts.mjs` → `trailLayouts.json`).
 */
import { averageInterval, durationWithinLimits, MAX_ERRORS } from "./metricLimits";
import layouts from "./trailLayouts.json";
import type { Metrics } from "./types";

export const CIRCLES = 12;
export const DIAMETER = 64; // px в координатах раскладки (ТЗ 8.4.3)
export const MIN_DISTANCE = 1.6 * DIAMETER;
export const BOX = { width: layouts.box.width, height: layouts.box.height };
export const LAYOUTS: { x: number; y: number }[][] = layouts.layouts;

export interface TrailState {
  next: number; // какой номер ждём (1…12), 13 — готово
  errors: number;
  correctAt: number[]; // время верных тапов
  lastError: number | null; // номер, по которому ошиблись (для вспышки)
}

export function initialTrail(): TrailState {
  return { next: 1, errors: 0, correctAt: [], lastError: null };
}

export function trailReducer(state: TrailState, action: { type: "tap"; n: number; at: number }): TrailState {
  if (state.next > CIRCLES) return state;
  if (action.n === state.next) return { ...state, next: state.next + 1, correctAt: [...state.correctAt, action.at], lastError: null };
  if (action.n < state.next) return state; // повторный тап по уже соединённому — не ошибка
  return { ...state, errors: state.errors + 1, lastError: action.n };
}

export function trailMetrics(state: TrailState, shownAt: number, layoutId: number): Metrics["trail"] {
  const taps = state.correctAt;
  const last = taps[taps.length - 1] ?? shownAt;
  const intervals = taps.slice(1).map((t, i) => t - taps[i]!);
  return {
    duration_ms: durationWithinLimits(last - shownAt),
    errors: Math.min(MAX_ERRORS, state.errors),
    mean_inter_tap_ms: averageInterval(intervals),
    layout_id: normalizeLayoutId(layoutId),
  };
}

export function normalizeLayoutId(id: number): number {
  const count = LAYOUTS.length;
  return Number.isInteger(id) ? ((id % count) + count) % count : 0;
}

/** FNV-1a — стабильный хеш строки (одинаковый на всех телефонах). */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const ch of new TextEncoder().encode(text)) {
    hash ^= ch;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Раскладка дня = hash(recipient_id + date) % 10 (ТЗ 8.4.3). */
export function layoutOfDay(recipientId: string, localDate: string): number {
  return fnv1a(`${recipientId}${localDate}`) % LAYOUTS.length;
}

export function pathLength(layout: { x: number; y: number }[]): number {
  return layout.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - layout[i]!.x, p.y - layout[i]!.y), 0);
}
