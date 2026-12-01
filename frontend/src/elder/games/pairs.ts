import { durationWithinLimits, MAX_PAIR_MOVES } from "./metricLimits";
import type { Metrics } from "./types";

/**
 * «Найди пару» (ТЗ 8.4.2): 12 карточек, 6 пар. Ход — открыть две карточки. `efficiency = 6 / moves`.
 * Персеверативная ошибка — неудачный ход, где обе карточки уже открывались раньше и пара второй карточки уже была видна.
 */
export const PAIR_COUNT = 6;

export interface PairsState {
  symbols: string[]; // символ каждой из 12 карточек
  open: number[]; // открытые сейчас (0–2)
  matched: number[];
  seen: number[]; // карточки, которые хоть раз открывались
  seenAtMoveStart: number[]; // что было видно до начала текущего хода
  moves: number;
  perseverativeErrors: number;
  lastMoveAt: number | null;
  waitingClose: boolean; // две несовпавшие открыты — закроются через 1 с
}

export type PairsAction = { type: "flip"; card: number; at: number } | { type: "close" };

export function initialPairs(symbols: string[]): PairsState {
  return { symbols, open: [], matched: [], seen: [], seenAtMoveStart: [], moves: 0, perseverativeErrors: 0, lastMoveAt: null, waitingClose: false };
}

export function pairsDone(state: PairsState): boolean {
  return state.matched.length === state.symbols.length;
}

export function pairsReducer(state: PairsState, action: PairsAction): PairsState {
  if (action.type === "close") return state.waitingClose ? { ...state, open: [], waitingClose: false } : state;
  const card = action.card;
  if (state.waitingClose || pairsDone(state) || state.matched.includes(card) || state.open.includes(card)) return state;
  if (card < 0 || card >= state.symbols.length) return state;
  if (state.open.length === 0) {
    return {
      ...state,
      open: [card],
      seenAtMoveStart: state.seen,
      seen: state.seen.includes(card) ? state.seen : [...state.seen, card],
    };
  }
  const first = state.open[0]!;
  const moves = state.moves + 1;
  const before = state.seenAtMoveStart;
  const seen = state.seen.includes(card) ? state.seen : [...state.seen, card];
  if (state.symbols[first] === state.symbols[card]) {
    return { ...state, open: [], matched: [...state.matched, first, card], seen, moves, lastMoveAt: action.at };
  }
  const partner = state.symbols.findIndex((s, i) => s === state.symbols[card] && i !== card);
  // Обе карточки открывались до этого хода, и пара второй тоже уже была видна — человек мог знать, где она.
  const perseverative = before.includes(first) && before.includes(card) && before.includes(partner);
  return {
    ...state,
    open: [first, card],
    seen,
    moves,
    lastMoveAt: action.at,
    perseverativeErrors: state.perseverativeErrors + (perseverative ? 1 : 0),
    waitingClose: true,
  };
}

/** Колода: 6 случайных символов из пула, каждый дважды, перемешано. */
function shuffle(symbols: string[], random: () => number): string[] {
  for (let i = symbols.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [symbols[i], symbols[j]] = [symbols[j]!, symbols[i]!];
  }
  return symbols;
}

export function makeDeck(pool: readonly string[], random: () => number = Math.random): string[] {
  const picked = shuffle([...pool], random).slice(0, PAIR_COUNT);
  return shuffle([...picked, ...picked], random);
}

export function pairsMetrics(state: PairsState, durationMs: number): Metrics["pairs"] {
  const moves = Math.min(MAX_PAIR_MOVES, Math.max(PAIR_COUNT, state.moves));
  return {
    moves,
    efficiency: PAIR_COUNT / moves,
    perseverative_errors: Math.min(state.perseverativeErrors, moves - PAIR_COUNT),
    duration_ms: durationWithinLimits(durationMs),
  };
}
