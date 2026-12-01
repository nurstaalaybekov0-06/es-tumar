import type { Schemas } from "@/api/client";

/** Результат не учтён в норме (плохое самочувствие, острое состояние, исключён семьёй) — показываем серым. */
export function isExcluded(context: Schemas["SessionContextOut"] | null | undefined): boolean {
  return Boolean(context?.excluded_from_index);
}
