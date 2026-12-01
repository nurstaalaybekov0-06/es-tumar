import type { components } from "@/api/schema";

type Schemas = components["schemas"];

export type DailyGame = "sequence" | "pairs" | "trail";
export type Metrics = {
  sequence: Schemas["SequenceMetrics"];
  pairs: Schemas["PairsMetrics"];
  trail: Schemas["TrailMetrics"];
};

export interface GameResult<G extends DailyGame = DailyGame> {
  metrics: Metrics[G];
  startedAt: Date;
  finishedAt: Date;
}

export interface GameProps<G extends DailyGame> {
  /** Тренировка: короткий вариант, результат не записывается (ТЗ 8.4). */
  practice?: boolean;
  onFinish: (result: GameResult<G>) => void;
}
