/**
 * Цвета состояний кабинета (ТЗ 6, 8.6.5): для когнитивных показателей — только зелёный / жёлтый / оранжевый.
 * Красный — только «Срочно сегодня» (острое состояние, 8.24.4) и тревоги безопасности.
 */
export type Tone = "ok" | "mild" | "notable" | "urgent" | "neutral";

export const TONE_CLASS: Record<Tone, string> = {
  ok: "bg-level-ok-bg text-level-ok-fg",
  mild: "bg-level-mild-bg text-level-mild-fg",
  notable: "bg-level-notable-bg text-level-notable-fg",
  urgent: "bg-danger-hover text-on-danger",
  neutral: "bg-sage text-ink",
};

export function signalTone(level: "watch" | "discuss" | "visit" | "urgent"): Tone {
  return ({ watch: "ok", discuss: "mild", visit: "notable", urgent: "urgent" } as const)[level];
}

export function indexTone(label: "green" | "yellow" | "orange" | null | undefined): Tone {
  return label ? ({ green: "ok", yellow: "mild", orange: "notable" } as const)[label] : "neutral";
}

export function domainTone(label: "normal" | "slightly_below" | "notably_below" | null | undefined): Tone {
  return label ? ({ normal: "ok", slightly_below: "mild", notably_below: "notable" } as const)[label] : "neutral";
}

export function clockTone(level: "ok" | "attention" | "concern" | null | undefined): Tone {
  return level ? ({ ok: "ok", attention: "mild", concern: "notable" } as const)[level] : "neutral";
}

/** Тревоги безопасности могут быть красными; когнитивные — нет. */
export function alertTone(kind: string, severity: "info" | "warning" | "critical"): Tone {
  const cognitive = ["decline", "clock_drop", "observation_flag", "mood_flag"].includes(kind);
  if (severity === "critical" && !cognitive) return "urgent";
  if (severity === "info") return "neutral";
  return cognitive ? "mild" : "notable";
}
