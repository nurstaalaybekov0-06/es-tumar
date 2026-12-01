import { useTranslation } from "react-i18next";

import type { Schemas } from "@/api/client";

/** Пометки контекста результата (ТЗ 6.1): «с помощью», «не учтено в норме» и почему. */
export function ContextMarks({ context }: { context: Schemas["SessionContextOut"] | null | undefined }) {
  const { t } = useTranslation();
  if (!context) return null;
  const marks = [
    context.assisted ? t("family.tests.context.assisted") : null,
    context.excluded_from_index && context.excluded_reason ? t(`family.tests.context.${context.excluded_reason}`) : null,
  ].filter(Boolean);
  if (!marks.length) return null;
  return <p className="text-sm text-ink-muted">{marks.join(" · ")}</p>;
}
