import { useTranslation } from "react-i18next";

import { Checkbox } from "@/ui/Checkbox";
import { ChoiceCards } from "@/ui/ChoiceCards";
import { Field } from "@/ui/Field";

import { EDUCATION_OPTIONS } from "./education";
import { MAX_BIRTH_YEAR, MIN_BIRTH_YEAR, type ProfileErrors, type ProfileForm } from "./profileForm";

interface Props {
  form: ProfileForm;
  onChange: (form: ProfileForm) => void;
  errors: ProfileErrors;
}

/** Мастер, шаг 1 «Данные» (ТЗ 6.1). */
export function AboutFields({ form, onChange, errors }: Props) {
  const { t } = useTranslation();
  const set = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => onChange({ ...form, [key]: value });
  return (
    <div className="flex flex-col gap-6">
      <Field label={t("family.profile.fullName")} hint={t("family.profile.fullNameHint")} name="full_name" autoComplete="off" maxLength={120} value={form.full_name} onChange={(e) => set("full_name", e.target.value)} error={errors.full_name && t(errors.full_name)} />
      <Field label={t("family.profile.displayName")} hint={t("family.profile.displayNameHint")} name="display_name" autoComplete="off" maxLength={40} value={form.display_name} onChange={(e) => set("display_name", e.target.value)} error={errors.display_name && t(errors.display_name)} />
      <Field
        label={t("family.profile.birthYear")}
        name="birth_year"
        inputMode="numeric"
        autoComplete="off"
        maxLength={4}
        placeholder={`${MIN_BIRTH_YEAR}–${MAX_BIRTH_YEAR}`}
        className="max-w-48"
        value={form.birth_year}
        onChange={(e) => set("birth_year", e.target.value.replace(/\D/g, ""))}
        error={errors.birth_year && t(errors.birth_year)}
      />
      <ChoiceCards
        legend={t("family.profile.language")}
        name="locale"
        value={form.locale}
        onChange={(v) => set("locale", v)}
        columns={2}
        choices={[
          { value: "ky", title: <span lang="ky">{t("common.language.ky")}</span> },
          { value: "ru", title: <span lang="ru">{t("common.language.ru")}</span> },
        ]}
      />
      <ChoiceCards
        legend={t("family.profile.gender")}
        hint={t("family.profile.genderHint")}
        name="gender"
        value={form.grammatical_gender || "skip"}
        onChange={(v) => set("grammatical_gender", v === "skip" ? "" : v)}
        columns={3}
        choices={[
          { value: "f", title: t("family.profile.genderF") },
          { value: "m", title: t("family.profile.genderM") },
          { value: "skip", title: t("family.profile.genderSkip") },
        ]}
      />
    </div>
  );
}

/** Мастер, шаг 2 «О человеке»: для правильного чтения тестов (ТЗ 6.1, 8.1.8). */
export function PersonFields({ form, onChange, errors }: Props) {
  const { t } = useTranslation();
  const set = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => onChange({ ...form, [key]: value });
  return (
    <div className="flex flex-col gap-6">
      <ChoiceCards
        legend={t("family.profile.education")}
        hint={t("family.profile.educationHint")}
        name="education"
        value={form.education}
        onChange={(v) => set("education", v)}
        columns={2}
        error={errors.education && t(errors.education)}
        choices={EDUCATION_OPTIONS.map(({ key }) => ({ value: key, title: t(`family.profile.educationOptions.${key}`) }))}
      />
      <ChoiceCards
        legend={t("family.profile.readsWrites")}
        name="reads_writes"
        value={form.reads_writes}
        onChange={(v) => set("reads_writes", v)}
        columns={3}
        choices={[
          { value: "yes", title: t("family.profile.yes") },
          { value: "no", title: t("family.profile.no") },
          { value: "unknown", title: t("family.profile.unknown") },
        ]}
      />
      <div className="flex flex-col">
        <Checkbox label={t("family.profile.glasses")} checked={form.wears_glasses} onChange={(e) => set("wears_glasses", e.target.checked)} />
        <Checkbox label={t("family.profile.hearingAid")} checked={form.hearing_aid} onChange={(e) => set("hearing_aid", e.target.checked)} />
      </div>
    </div>
  );
}
