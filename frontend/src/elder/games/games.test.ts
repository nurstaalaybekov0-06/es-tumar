import { describe, expect, it } from "vitest";

import layoutsFile from "./trailLayouts.json";
import { initialPairs, makeDeck, pairsDone, pairsMetrics, pairsReducer, type PairsState } from "./pairs";
import { initialSequence, MAX_LENGTH, randomTarget, sequenceMetrics, sequenceReducer, type SequenceState } from "./sequence";
import { CIRCLES, DIAMETER, initialTrail, LAYOUTS, layoutOfDay, MIN_DISTANCE, pathLength, trailMetrics, trailReducer } from "./trail";

function play(state: SequenceState, target: number[], taps: number[], start = 0): SequenceState {
  let s = sequenceReducer(state, { type: "show", target });
  s = sequenceReducer(s, { type: "ready" });
  taps.forEach((tile, i) => {
    s = sequenceReducer(s, { type: "tap", tile, at: start + i * 500 });
  });
  return s;
}

const seq = (n: number) => Array.from({ length: n }, (_, i) => i % 9);

describe("«Повтори порядок» (ТЗ 8.4.1)", () => {
  it("начинает с 2; успех — длина +1", () => {
    let s = initialSequence();
    expect(s.length).toBe(2);
    s = play(s, [0, 1], [0, 1]);
    expect(s).toMatchObject({ length: 3, span: 2, attempt: 1, phase: "show", errors: 0 });
  });

  it("ошибка — ещё попытка той же длины; две ошибки на длине — конец", () => {
    let s = play(initialSequence(), [0, 1], [0, 1]); // длина 3
    s = play(s, [2, 3, 4], [2, 5]);
    expect(s).toMatchObject({ length: 3, attempt: 2, errors: 1, phase: "show", span: 2 });
    s = play(s, [6, 7, 8], [6, 7, 1]);
    expect(s).toMatchObject({ phase: "done", errors: 2, span: 2 });
  });

  it("ошибка, затем успех на той же длине — дальше растёт", () => {
    let s = play(initialSequence(), [0, 1], [1]);
    s = play(s, [3, 4], [3, 4]);
    expect(s).toMatchObject({ length: 3, attempt: 1, span: 2, errors: 1 });
  });

  it("максимум 9 — после верной цепочки из 9 конец", () => {
    let s = initialSequence();
    for (let n = 2; n <= MAX_LENGTH; n += 1) s = play(s, seq(n), seq(n));
    expect(s).toMatchObject({ phase: "done", span: 9, length: 9 });
  });

  it("метрики: span, errors, средний интервал между тапами", () => {
    const s = play(play(initialSequence(), [0, 1], [0, 1]), [2, 3, 4], [2, 3, 4]);
    expect(sequenceMetrics(s, 60_000)).toEqual({ span: 3, errors: 0, mean_inter_tap_ms: 500, duration_ms: 60_000 });
  });

  it("случайная цепочка не повторяет плитку подряд", () => {
    let i = 0;
    const values = [0.1, 0.1, 0.5, 0.5, 0.9];
    const target = randomTarget(3, () => values[i++ % values.length]!);
    expect(target).toEqual([0, 4, 8]);
  });
});

function flips(state: PairsState, cards: number[]): PairsState {
  let s = state;
  for (const card of cards) {
    s = pairsReducer(s, { type: "flip", card });
    if (s.waitingClose) s = pairsReducer(s, { type: "close" });
  }
  return s;
}

describe("«Найди пару» (ТЗ 8.4.2)", () => {
  const deck = ["A", "B", "C", "D", "E", "F", "A", "B", "C", "D", "E", "F"];

  it("идеальная игра — 6 ходов, efficiency 1", () => {
    const s = flips(initialPairs(deck), [0, 6, 1, 7, 2, 8, 3, 9, 4, 10, 5, 11]);
    expect(pairsDone(s)).toBe(true);
    expect(pairsMetrics(s, 30_000)).toEqual({ moves: 6, efficiency: 1, perseverative_errors: 0, duration_ms: 30_000 });
  });

  it("несовпавшие закрываются; ход считается", () => {
    let s = pairsReducer(initialPairs(deck), { type: "flip", card: 0 });
    s = pairsReducer(s, { type: "flip", card: 1 });
    expect(s).toMatchObject({ open: [0, 1], waitingClose: true, moves: 1 });
    expect(pairsReducer(s, { type: "flip", card: 2 })).toBe(s); // пока открыты две — третья не открывается
    expect(pairsReducer(s, { type: "close" })).toMatchObject({ open: [], waitingClose: false });
  });

  it("персеверативная ошибка: обе карточки видели раньше и пара второй уже была видна", () => {
    // ход 1: A(0) + B(1) — мимо; ход 2: B(7) + C(2) — мимо (видели только 0,1 — не персеверация)
    let s = flips(initialPairs(deck), [0, 1, 7, 2]);
    expect(s.perseverativeErrors).toBe(0);
    // ход 3: A(0) + B(1) снова: обе видели, пара B(1) — карточка 7 — тоже видна → персеверация
    s = flips(s, [0, 1]);
    expect(s.perseverativeErrors).toBe(1);
    expect(s.moves).toBe(3);
  });

  it("efficiency = 6 / moves", () => {
    const s = flips(initialPairs(deck), [0, 1, 0, 6, 1, 7, 2, 8, 3, 9, 4, 10, 5, 11]);
    expect(pairsMetrics(s, 1).moves).toBe(7);
    expect(pairsMetrics(s, 1).efficiency).toBeCloseTo(6 / 7, 4);
  });

  it("колода — 6 пар из пула", () => {
    const pool = ["🍎", "🐎", "🐑", "🍞", "🔑", "🌷", "🐕", "🐈"];
    const deck2 = makeDeck(pool);
    expect(deck2).toHaveLength(12);
    expect(new Set(deck2).size).toBe(6);
    for (const symbol of new Set(deck2)) expect(deck2.filter((s) => s === symbol)).toHaveLength(2);
  });
});

describe("«Соедини по порядку» (ТЗ 8.4.3)", () => {
  it("10 раскладок по 12 кругов внутри поля, расстояние ≥ 1.6 диаметра", () => {
    expect(LAYOUTS).toHaveLength(10);
    for (const layout of LAYOUTS) {
      expect(layout).toHaveLength(CIRCLES);
      for (const p of layout) {
        expect(p.x - DIAMETER / 2).toBeGreaterThanOrEqual(0);
        expect(p.y - DIAMETER / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + DIAMETER / 2).toBeLessThanOrEqual(layoutsFile.box.width);
        expect(p.y + DIAMETER / 2).toBeLessThanOrEqual(layoutsFile.box.height);
      }
      for (let i = 0; i < layout.length; i += 1) {
        for (let j = i + 1; j < layout.length; j += 1) {
          expect(Math.hypot(layout[i]!.x - layout[j]!.x, layout[i]!.y - layout[j]!.y)).toBeGreaterThanOrEqual(MIN_DISTANCE);
        }
      }
    }
  });

  it("длина пути 1→12 — в пределах ±10 % от целевой", () => {
    for (const layout of LAYOUTS) {
      expect(Math.abs(pathLength(layout) - layoutsFile.target_length)).toBeLessThanOrEqual(0.1 * layoutsFile.target_length);
    }
  });

  it("раскладка дня стабильна и в диапазоне 0–9", () => {
    const a = layoutOfDay("r1", "2026-12-01");
    expect(a).toBe(layoutOfDay("r1", "2026-12-01"));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(10);
    const days = new Set(Array.from({ length: 30 }, (_, i) => layoutOfDay("r1", `2026-12-${String(i + 1).padStart(2, "0")}`)));
    expect(days.size).toBeGreaterThan(3);
  });

  it("неверный тап — ошибка; метрики от появления до последнего верного тапа", () => {
    let s = initialTrail();
    s = trailReducer(s, { type: "tap", n: 1, at: 1000 });
    s = trailReducer(s, { type: "tap", n: 3, at: 1500 });
    expect(s).toMatchObject({ errors: 1, lastError: 3, next: 2 });
    s = trailReducer(s, { type: "tap", n: 1, at: 1600 }); // уже соединённый — не ошибка
    expect(s.errors).toBe(1);
    for (let n = 2; n <= 12; n += 1) s = trailReducer(s, { type: "tap", n, at: 1000 + n * 1000 });
    expect(s.next).toBe(13);
    expect(trailMetrics(s, 0, 4)).toEqual({ duration_ms: 13_000, errors: 1, mean_inter_tap_ms: 1090.9, layout_id: 4 });
  });
});
