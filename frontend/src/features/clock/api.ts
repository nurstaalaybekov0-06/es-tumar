import { api } from "@/api/client";
import type { Language } from "@/i18n";

import type { ClockInput } from "./types";

/** Гостевая оценка рисунка (ТЗ 10.1). */
export function scoreGuestClock(input: ClockInput, lang: Language, educationYears: number | null) {
  return api.POST("/api/public/clock/score", {
    params: { query: { lang, ...(educationYears === null ? {} : { education_years: educationYears }) } },
    body: input,
  });
}

/** Ответ оценки в том виде, в каком его отдаёт openapi-fetch (кортежи — массивы). */
export type ClockScore = NonNullable<Awaited<ReturnType<typeof scoreGuestClock>>["data"]>;
