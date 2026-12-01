export interface GameResult {
  metrics: Record<string, unknown>;
  startedAt: Date;
  finishedAt: Date;
}

export interface GameProps {
  /** Тренировка: короткий вариант, результат не записывается (ТЗ 8.4). */
  practice?: boolean;
  onFinish: (result: GameResult) => void;
}
