/** Геометрия холста теста часов (ТЗ 8.1.2). */

/** Логическая система координат фиксируется в начале теста и не зависит от размера экрана. */
export const LOGICAL_SIZE = 360;
export const LINE_WIDTH_CSS = 4;
const MAX_SIDE = 600;

/** Сторона квадратного холста, CSS px: min(innerWidth − 32, innerHeight − 260, 600). */
export function canvasSide(innerWidth: number, innerHeight: number): number {
  return Math.max(0, Math.min(innerWidth - 32, innerHeight - 260, MAX_SIDE));
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** x = (clientX − rect.left) · logicalW / rect.width (аналогично y); null, если холст ещё не размечен. */
export function toLogical(
  clientX: number,
  clientY: number,
  rect: RectLike,
  logicalW = LOGICAL_SIZE,
  logicalH = LOGICAL_SIZE,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) * logicalW) / rect.width,
    y: ((clientY - rect.top) * logicalH) / rect.height,
  };
}
