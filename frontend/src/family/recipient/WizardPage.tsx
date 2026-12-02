import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";

import { api, type Schemas } from "@/api/client";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { Field } from "@/ui/Field";
import { ErrorState } from "@/ui/states";

import { CardWorkspace } from "../card/CardWorkspace";
import { IqcodeForm } from "../observations/IqcodeForm";
import { PairingPanel } from "./PairingPanel";
import { AboutFields, PersonFields } from "./ProfileFields";
import { EMPTY_PROFILE, profilePayload, validateProfile, type ProfileErrors, type ProfileForm } from "./profileForm";
import { SupportLevelPicker } from "./SupportLevelPicker";
import type { SupportLevel } from "./supportLevels";
import { recipientKey } from "./useRecipient";

const STEPS = ["about", "person", "support", "consent", "phone", "questionnaire", "setup"] as const;
type Step = (typeof STEPS)[number];

/**
 * `/family/new` — мастер «Добавить близкого» (ТЗ 6.1, шаги 1–7). Близкий создаётся на шаге согласия;
 * телефон, опросник и быстрая настройка — после.
 */
export function WizardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>("about");
  const [form, setForm] = useState<ProfileForm>(EMPTY_PROFILE);
  const [relation, setRelation] = useState("");
  const [support, setSupport] = useState<SupportLevel | null>(null);
  const [supportError, setSupportError] = useState(false);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [rid, setRid] = useState<string | null>(null);
  const [phoneConnected, setPhoneConnected] = useState(false);
  const [fillIq, setFillIq] = useState(false);
  const onConnected = useCallback(() => setPhoneConnected(true), []);
  const creationStarted = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const fields = useRef<HTMLFormElement>(null);
  const index = STEPS.indexOf(step);
  function go(to: Step) {
    setErrors({});
    setSupportError(false);
    setStep(to);
  }

  useLayoutEffect(() => {
    heading.current?.focus();
  }, [step, fillIq]);

  useLayoutEffect(() => {
    if (Object.keys(errors).length || supportError) {
      fields.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
    }
  }, [errors, supportError]);

  const create = useMutation({
    mutationFn: async (body: Schemas["RecipientCreate"]) => {
      const { data, error } = await api.POST("/api/recipients", { body });
      if (error || !data) throw new Error("create");
      return data;
    },
    onSuccess: (data) => {
      setRid(data.id);
      queryClient.setQueryData(recipientKey(data.id), data);
      void queryClient.invalidateQueries({ queryKey: ["recipients"] });
      setStep("phone");
    },
    onError: () => { creationStarted.current = false; },
  });

  function next(event: FormEvent) {
    event.preventDefault();
    if (step === "about" || step === "person") {
      const found = validateProfile(form, step);
      if (Object.keys(found).length) {
        setErrors(found);
        return;
      }
      go(step === "about" ? "person" : "support");
    } else if (step === "support") {
      if (support) go("consent");
      else if (supportError) fields.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
      else setSupportError(true);
    } else if (step === "consent" && consent && support && !creationStarted.current) {
      creationStarted.current = true;
      create.mutate({ ...profilePayload(form), support_level: support, relation: relation.trim() || null, consent });
    }
  }

  const finish = () => navigate(rid ? `/family/${rid}` : "/family", { replace: true });
  const previous = rid === null && index > 0 ? STEPS[index - 1] : undefined;

  return (
    <section aria-labelledby="wizard-title" className="max-w-3xl">
      <p id="wizard-progress" className="text-ink-muted">
        {t("family.wizard.title")} · {t("family.wizard.step", { n: index + 1, total: STEPS.length })}
      </p>
      <ol aria-hidden="true" className="mt-3 flex gap-1.5">
        {STEPS.map((s, i) => (
          <li key={s} className={`h-1.5 flex-1 rounded-full ${i <= index ? "bg-primary" : "bg-line"}`} />
        ))}
      </ol>
      <h1 id="wizard-title" aria-describedby="wizard-progress" ref={heading} tabIndex={-1} className="mt-6 font-display text-2xl font-semibold sm:text-3xl">
        {step === "questionnaire"
          ? t("family.wizard.questionnaireTitle")
          : step === "setup"
            ? t("family.wizard.setupTitle")
            : step === "phone"
              ? t("family.pairing.title")
              : t(`family.wizard.steps.${step}`)}
      </h1>

      {step === "questionnaire" && fillIq && rid ? (
        <div className="mt-6">
          <IqcodeForm rid={rid} name={form.display_name.trim()} onDone={() => { setFillIq(false); go("setup"); }} onCancel={() => setFillIq(false)} />
        </div>
      ) : step === "setup" && rid ? (
        // Шаг 7 — вне формы мастера: у карточки своя форма.
        <div className="mt-6 flex flex-col gap-8">
          <p className="max-w-prose text-lg">{t("family.wizard.setupText")}</p>
          <div className="flex flex-col gap-3">
            <Link to={`/family/${rid}/safety`} className="w-fit font-semibold text-lake underline underline-offset-4">
              {t("family.wizard.setupHome")}
            </Link>
            <Link to={`/family/${rid}/reminders`} className="w-fit font-semibold text-lake underline underline-offset-4">
              {t("family.wizard.setupReminder")}
            </Link>
          </div>
          <section aria-labelledby="wizard-card" className="flex flex-col gap-4">
            <h2 id="wizard-card" className="text-xl font-semibold">{t("family.card.title")}</h2>
            <p className="max-w-prose text-ink-muted">{t("family.card.lead")}</p>
            <CardWorkspace rid={rid} compact />
          </section>
          <Button size="lg" onClick={finish} className="self-start max-sm:w-full">{t("family.wizard.finish")}</Button>
        </div>
      ) : (
      <form ref={fields} noValidate onSubmit={next} className="mt-6 flex flex-col gap-8">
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
              setSupportError(false);
            }}
            error={supportError ? t("family.wizard.required") : undefined}
          />
        )}
        {step === "consent" && (
          <div className="flex flex-col gap-4">
            <Checkbox
              label={t("family.wizard.consentText")}
              checked={consent}
              required
              disabled={create.isPending}
              aria-describedby={consent ? undefined : "consent-needed"}
              onChange={(e) => setConsent(e.target.checked)}
            />
            {!consent && <p id="consent-needed" className="text-sm text-ink-muted">{t("family.wizard.consentNeeded")}</p>}
            {create.isError && <ErrorState message={t("family.wizard.createError")} />}
          </div>
        )}
        {step === "phone" && rid && (
          <div className="flex flex-col gap-4">
            {support === "supervised" && <p className="text-ink-muted">{t("family.pairing.optional")}</p>}
            <PairingPanel rid={rid} onConnected={onConnected} />
          </div>
        )}
        {step === "questionnaire" && (
          <div className="flex flex-col items-start gap-4">
            <p className="max-w-prose text-lg">{t("family.wizard.questionnaireText")}</p>
            <Button size="lg" className="max-sm:w-full" onClick={() => setFillIq(true)}>{t("family.observations.fill")}</Button>
          </div>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center empty:hidden">
          {previous && (
            <Button variant="quiet" className="self-start" disabled={create.isPending} onClick={() => { create.reset(); go(previous); }}>
              {t("family.wizard.back")}
            </Button>
          )}
          {step === "phone" ? (
            phoneConnected ? (
              <Button size="lg" onClick={() => go("questionnaire")} className="max-sm:w-full sm:ml-auto">
                {t("family.wizard.next")}
              </Button>
            ) : support === "supervised" ? (
              <Button variant="quiet" className="self-start" onClick={() => go("questionnaire")}>
                {t("family.wizard.later")}
              </Button>
            ) : null
          ) : step === "questionnaire" ? (
            <Button variant="quiet" onClick={() => go("setup")} className="self-start">
              {t("family.wizard.postpone")}
            </Button>
          ) : (
            <Button type="submit" size="lg" className="max-sm:w-full sm:ml-auto" disabled={(step === "consent" && !consent) || create.isPending}>
              {step === "consent" ? t("family.wizard.create") : t("family.wizard.next")}
            </Button>
          )}
        </div>
      </form>
      )}
    </section>
  );
}
