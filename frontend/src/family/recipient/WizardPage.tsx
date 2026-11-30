import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { Field } from "@/ui/Field";
import { ErrorState } from "@/ui/states";

import { PairingPanel } from "./PairingPanel";
import { AboutFields, PersonFields } from "./ProfileFields";
import { EMPTY_PROFILE, profilePayload, validateProfile, type ProfileErrors, type ProfileForm } from "./profileForm";
import { SupportLevelPicker } from "./SupportLevelPicker";
import type { SupportLevel } from "./supportLevels";

const STEPS = ["about", "person", "support", "consent", "phone", "questionnaire", "setup"] as const;
type Step = (typeof STEPS)[number];

/**
 * `/family/new` — мастер «Добавить близкого» (ТЗ 6.1, шаги 1–7). Близкий создаётся на шаге согласия;
 * телефон, опросник и быстрая настройка — после, их можно отложить.
 */
export function WizardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>("about");
  const [form, setForm] = useState<ProfileForm>(EMPTY_PROFILE);
  const [relation, setRelation] = useState("");
  const [support, setSupport] = useState<SupportLevel | null>(null);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [rid, setRid] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const index = STEPS.indexOf(step);
  const go = (to: number) => setStep(STEPS[Math.max(0, Math.min(STEPS.length - 1, to))] ?? "about");

  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step]);

  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients", {
        body: { ...profilePayload(form), support_level: support ?? "supported", relation: relation.trim() || null, consent: true },
      });
      if (error || !data) throw new Error("create");
      return data;
    },
    onSuccess: async (data) => {
      setRid(data.id);
      await queryClient.invalidateQueries({ queryKey: ["recipients"] });
      setStep("phone");
    },
  });

  function next(event: FormEvent) {
    event.preventDefault();
    if (step === "about" || step === "person") {
      const found = validateProfile(form, step);
      setErrors(found);
      if (Object.keys(found).length) return;
    }
    if (step === "support" && !support) {
      setSupportError(t("family.wizard.required"));
      return;
    }
    if (step === "consent") {
      if (consent && !create.isPending) create.mutate();
      return;
    }
    go(index + 1);
  }

  const finish = () => navigate(rid ? `/family/${rid}` : "/family", { replace: true });
  const created = rid !== null;

  return (
    <section aria-labelledby="wizard-title" className="max-w-3xl">
      <p className="text-ink-muted">
        {t("family.wizard.title")} · {t("family.wizard.step", { n: index + 1, total: STEPS.length })}
      </p>
      <ol aria-hidden="true" className="mt-3 flex gap-1.5">
        {STEPS.map((s, i) => (
          <li key={s} className={`h-1.5 flex-1 rounded-full ${i <= index ? "bg-primary" : "bg-line"}`} />
        ))}
      </ol>
      <h1 id="wizard-title" ref={heading} tabIndex={-1} className="mt-6 font-display text-2xl font-semibold sm:text-3xl">
        {step === "questionnaire"
          ? t("family.wizard.questionnaireTitle")
          : step === "setup"
            ? t("family.wizard.setupTitle")
            : step === "phone"
              ? t("family.pairing.title")
              : t(`family.wizard.steps.${step}`)}
      </h1>

      <form noValidate onSubmit={next} className="mt-6 flex flex-col gap-8">
        {step === "about" && (
          <>
            <AboutFields form={form} onChange={setForm} errors={errors} />
            <Field label={t("family.profile.relation")} hint={t("family.profile.relationHint")} name="relation" autoComplete="off" maxLength={40} value={relation} onChange={(e) => setRelation(e.target.value)} />
          </>
        )}
        {step === "person" && <PersonFields form={form} onChange={setForm} errors={errors} />}
        {step === "support" && (
          <SupportLevelPicker
            value={support}
            onChange={(v) => {
              setSupport(v);
              setSupportError(null);
            }}
            error={supportError}
          />
        )}
        {step === "consent" && (
          <div className="flex flex-col gap-4">
            <Checkbox label={t("family.wizard.consentText")} checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            {!consent && <p className="text-sm text-ink-muted">{t("family.wizard.consentNeeded")}</p>}
            {create.isError && <ErrorState message={t("family.wizard.createError")} />}
          </div>
        )}
        {step === "phone" && rid && (
          <div className="flex flex-col gap-4">
            {support === "supervised" && <p className="text-ink-muted">{t("family.pairing.optional")}</p>}
            <PairingPanel rid={rid} />
          </div>
        )}
        {step === "questionnaire" && <p className="max-w-prose text-lg">{t("family.wizard.questionnaireText")}</p>}
        {step === "setup" && <p className="max-w-prose text-lg">{t("family.wizard.setupText")}</p>}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
          {!created && index > 0 && (
            <Button variant="quiet" className="-mx-2" onClick={() => go(index - 1)}>
              {t("family.wizard.back")}
            </Button>
          )}
          {step === "phone" ? (
            <>
              <Button size="lg" onClick={() => setStep("questionnaire")} className="max-sm:w-full sm:ml-auto">
                {t("family.wizard.next")}
              </Button>
              <Button variant="quiet" className="-mx-2" onClick={() => setStep("questionnaire")}>
                {t("family.wizard.later")}
              </Button>
            </>
          ) : step === "questionnaire" ? (
            <Button size="lg" onClick={() => setStep("setup")} className="max-sm:w-full sm:ml-auto">
              {t("family.wizard.postpone")}
            </Button>
          ) : step === "setup" ? (
            <Button size="lg" onClick={finish} className="max-sm:w-full sm:ml-auto">
              {t("family.wizard.finish")}
            </Button>
          ) : (
            <Button type="submit" size="lg" className="max-sm:w-full sm:ml-auto" disabled={(step === "consent" && !consent) || create.isPending}>
              {step === "consent" ? t("family.wizard.create") : t("family.wizard.next")}
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
