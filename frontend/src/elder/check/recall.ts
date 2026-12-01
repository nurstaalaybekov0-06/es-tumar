/**
 * «Запомни картинки» (ТЗ 8.2): 6 заранее заданных наборов по 9 картинок (3 цели + 6 отвлекающих), чередуются
 * по номеру проверки; цели соседних наборов не повторяются.
 */
import { EMOJI_POOL } from "../games/emoji";

export interface RecallSet {
  targets: readonly [string, string, string];
  distractors: readonly string[];
}

const P = EMOJI_POOL;
export const RECALL_SETS: readonly RecallSet[] = [
  { targets: [P[0], P[1], P[2]], distractors: [P[18], P[19], P[20], P[21], P[22], P[23]] },
  { targets: [P[3], P[4], P[5]], distractors: [P[24], P[25], P[26], P[27], P[28], P[0]] },
  { targets: [P[6], P[7], P[8]], distractors: [P[1], P[2], P[18], P[19], P[20], P[21]] },
  { targets: [P[9], P[10], P[11]], distractors: [P[22], P[23], P[24], P[25], P[3], P[4]] },
  { targets: [P[12], P[13], P[14]], distractors: [P[26], P[27], P[28], P[5], P[6], P[7]] },
  { targets: [P[15], P[16], P[17]], distractors: [P[8], P[9], P[10], P[11], P[18], P[19]] },
];

export const RECALL_PICK = 3;
export const MEMORIZE_MS = 8000;

export function recallSet(checkNumber: number): RecallSet {
  return RECALL_SETS[((checkNumber % RECALL_SETS.length) + RECALL_SETS.length) % RECALL_SETS.length]!;
}

export function recallGrid(set: RecallSet, random: () => number = Math.random): string[] {
  const all = [...set.targets, ...set.distractors];
  for (let i = all.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  return all;
}

export function recallMetrics(selected: readonly string[], set: RecallSet, durationMs: number) {
  return { hits: selected.filter((s) => set.targets.includes(s)).length, duration_ms: Math.max(1, Math.round(durationMs)) };
}

/** Номер проверки на этом телефоне (для чередования наборов). */
export function checkNumberKey(recipientId: string): string {
  return `es.checks.${recipientId}`;
}
