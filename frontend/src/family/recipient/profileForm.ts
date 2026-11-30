import type { Schemas } from "@/api/client";

import { educationKey, educationYears, type EducationKey } from "./education";

/** Состояние полей профиля близкого (мастер шаги 1–2 и настройки). */
export interface ProfileForm {
  full_name: string;
  display_name: string;
  birth_year: string;
  locale: "ky" | "ru";
  grammatical_gender: "f" | "m" | "";
  education: EducationKey | null;
  reads_writes: "yes" | "no" | "unknown";
  wears_glasses: boolean;
  hearing_aid: boolean;
}

export const EMPTY_PROFILE: ProfileForm = {
  full_name: "",
  display_name: "",
  birth_year: "",
  locale: "ky",
  grammatical_gender: "",
  education: null,
  reads_writes: "unknown",
  wears_glasses: false,
  hearing_aid: false,
};

export type ProfileErrors = Partial<Record<"full_name" | "display_name" | "birth_year" | "education", string>>;

export const MIN_BIRTH_YEAR = 1900;
export const MAX_BIRTH_YEAR = 2010;

/** Ошибки шага: `about` — имя, обращение, год; `person` — образование. Тексты — ключи i18n. */
export function validateProfile(form: ProfileForm, part: "about" | "person" | "all"): ProfileErrors {
  const errors: ProfileErrors = {};
  if (part !== "person") {
    if (!form.full_name.trim()) errors.full_name = "family.wizard.required";
    if (!form.display_name.trim()) errors.display_name = "family.wizard.required";
    const year = form.birth_year.trim();
    if (year && (!/^\d{4}$/.test(year) || Number(year) < MIN_BIRTH_YEAR || Number(year) > MAX_BIRTH_YEAR)) {
      errors.birth_year = "family.wizard.yearInvalid";
    }
  }
  if (part !== "about" && form.education === null) errors.education = "family.wizard.required";
  return errors;
}

export function profilePayload(form: ProfileForm) {
  return {
    full_name: form.full_name.trim(),
    display_name: form.display_name.trim(),
    birth_year: form.birth_year.trim() ? Number(form.birth_year.trim()) : null,
    locale: form.locale,
    grammatical_gender: form.grammatical_gender || null,
    education_years: form.education ? educationYears(form.education) : null,
    reads_writes: form.reads_writes === "unknown" ? null : form.reads_writes === "yes",
    wears_glasses: form.wears_glasses,
    hearing_aid: form.hearing_aid,
  } as const;
}

export function profileFromRecipient(r: Schemas["RecipientOut"]): ProfileForm {
  return {
    full_name: r.full_name,
    display_name: r.display_name,
    birth_year: r.birth_year == null ? "" : String(r.birth_year),
    locale: r.locale,
    grammatical_gender: r.grammatical_gender ?? "",
    education: educationKey(r.education_years),
    reads_writes: r.reads_writes == null ? "unknown" : r.reads_writes ? "yes" : "no",
    wears_glasses: r.wears_glasses,
    hearing_aid: r.hearing_aid,
  };
}
