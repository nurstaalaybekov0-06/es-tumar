import { describe, expect, it } from "vitest";

import { canvasSide, LOGICAL_SIZE, toLogical } from "./geometry";

describe("canvasSide (ТЗ 8.1.2)", () => {
  it.each([
    [360, 640, 328], // телефон: ширина − 32
    [390, 844, 358],
    [1280, 800, 540], // ноутбук: высота − 260
    [1920, 1200, 600], // большой экран: максимум 600
    [200, 300, 40], // короткий экран: высота − 260
    [640, 360, 100], // поворот телефона
    [640, 240, 0], // для холста нет места
  ])("%i×%i → %i", (w, h, side) => {
    expect(canvasSide(w, h)).toBe(side);
  });
});

describe("toLogical", () => {
  const rect = { left: 16, top: 100, width: 328, height: 328 };

  it("пересчитывает экранные координаты в логические 360×360", () => {
    expect(toLogical(16, 100, rect)).toEqual({ x: 0, y: 0 });
    expect(toLogical(16 + 328, 100 + 328, rect)).toEqual({ x: LOGICAL_SIZE, y: LOGICAL_SIZE });
    const mid = toLogical(16 + 164, 100 + 82, rect);
    expect(mid?.x).toBeCloseTo(180);
    expect(mid?.y).toBeCloseTo(90);
  });

  it("не зависит от размера холста на экране", () => {
    const big = { left: 0, top: 0, width: 600, height: 600 };
    expect(toLogical(300, 150, big)).toEqual({ x: 180, y: 90 });
  });

  it("неразмеченный холст → null", () => {
    expect(toLogical(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
});
