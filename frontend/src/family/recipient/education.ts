/** Образование в мастере: категории ТЗ 6.1 → число лет (хранится в `education_years`). */
export const EDUCATION_OPTIONS = [
  { key: "none", years: 0 },
  { key: "y1_4", years: 3 },
  { key: "y5_9", years: 7 },
  { key: "y10_11", years: 11 },
  { key: "y12plus", years: 13 },
  { key: "unknown", years: null },
] as const;

export type EducationKey = (typeof EDUCATION_OPTIONS)[number]["key"];

export function educationYears(key: EducationKey): number | null {
  return EDUCATION_OPTIONS.find((o) => o.key === key)?.years ?? null;
}

/** Обратно — для настроек: годы из профиля → категория. */
export function educationKey(years: number | null | undefined): EducationKey {
  if (years == null) return "unknown";
  if (years <= 0) return "none";
  if (years <= 4) return "y1_4";
  if (years <= 9) return "y5_9";
  if (years <= 11) return "y10_11";
  return "y12plus";
}
