/** Константы экрана теста часов (ТЗ 8.1.2). */
export const INACTIVITY_HINT_MS = 3 * 60 * 1000; // 3 минуты без активности — мягкая подсказка
export const INACTIVITY_CHECK_MS = 5_000;

/** Повтор рисования (ТЗ 8.1.10). */
export const LONG_PAUSE_MS = 3_000;
export const SEEK_STEP_MS = 1_000;

export const OVERLAY_LAYERS = ["circle", "expected", "numbers", "missing", "hands"] as const;
export type OverlayLayer = (typeof OVERLAY_LAYERS)[number];
