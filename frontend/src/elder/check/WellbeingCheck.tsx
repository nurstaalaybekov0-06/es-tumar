import { useState } from "react";
import { useTranslation } from "react-i18next";

import { BigButton } from "../ui/BigButton";
import { SpokenHeading } from "./SpokenHeading";

export interface WellbeingContext {
  feeling: "good" | "so_so" | "bad";
  slept_well?: boolean;
  glasses?: boolean;
  hearing_aid?: boolean;
}

type Step = "feeling" | "slept" | "glasses" | "putGlasses" | "hearing" | "putHearing" | "postpone";

/**
 * Самочувствие (ТЗ 8.22): ежедневно — один вопрос; перед проверкой — 2–4 (очки и слуховой аппарат — по профилю).
 * «Плохо» перед проверкой → предложение перенести.
 */
export function WellbeingCheck({
  mode,
  wearsGlasses,
  hearingAid,
  gender,
  disabled = false,
  onDone,
  onPostpone,
}: {
  mode: "daily" | "screening";
  wearsGlasses: boolean;
  hearingAid: boolean;
  gender?: "f" | "m" | null;
  disabled?: boolean;
  onDone: (context: WellbeingContext) => void;
  onPostpone?: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>("feeling");
  const [context, setContext] = useState<WellbeingContext>({ feeling: "good" });

  function afterSlept(next: WellbeingContext) {
    if (wearsGlasses) return setStep("glasses");
    if (hearingAid) return setStep("hearing");
    return finish(next);
  }
  function afterGlasses(next: WellbeingContext) {
    if (hearingAid) return setStep("hearing");
    return finish(next);
  }
  function finish(next: WellbeingContext) {
    if (mode === "screening" && next.feeling === "bad") return setStep("postpone");
    onDone(next);
  }
  const update = (patch: Partial<WellbeingContext>) => {
    const next = { ...context, ...patch };
    setContext(next);
    return next;
  };

  const questions = { feeling: "feeling", slept: "slept", glasses: "glasses", putGlasses: "putGlasses", hearing: "hearingAid", putHearing: "putHearing", postpone: "postpone" } as const;
  const putOn = t("wellbeing.putOn", { context: gender === "f" ? "female" : gender === "m" ? "male" : undefined });
  const yesNo = (onYes: () => void, onNo: () => void) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <BigButton onClick={onYes}>{t("wellbeing.yes")}</BigButton>
      <BigButton variant="neutral" onClick={onNo}>{t("wellbeing.no")}</BigButton>
    </div>
  );

  function actions() {
    switch (step) {
      case "feeling":
        return (["good", "so_so", "bad"] as const).map((feeling) => (
          <BigButton
            key={feeling}
            variant="neutral"
            onClick={() => {
              const next = update({ feeling });
              if (mode === "daily") onDone(next);
              else setStep("slept");
            }}
          >
            <span aria-hidden="true">{feeling === "good" ? "😊" : feeling === "so_so" ? "😐" : "😟"}</span>
            {t(`wellbeing.${feeling === "so_so" ? "soSo" : feeling}`)}
          </BigButton>
        ));
      case "slept":
        return yesNo(() => afterSlept(update({ slept_well: true })), () => afterSlept(update({ slept_well: false })));
      case "glasses":
        return yesNo(() => afterGlasses(update({ glasses: true })), () => setStep("putGlasses"));
      case "putGlasses":
        return <BigButton onClick={() => afterGlasses(update({ glasses: true }))}>{putOn}</BigButton>;
      case "hearing":
        return yesNo(() => finish(update({ hearing_aid: true })), () => setStep("putHearing"));
      case "putHearing":
        return <BigButton onClick={() => finish(update({ hearing_aid: true }))}>{putOn}</BigButton>;
      case "postpone":
        return (
          <>
            <BigButton onClick={onPostpone}>{t("wellbeing.postponeYes")}</BigButton>
            <BigButton variant="neutral" onClick={() => onDone(context)}>{t("wellbeing.continue")}</BigButton>
          </>
        );
    }
  }
  return (
    <section className="flex flex-col gap-4" aria-busy={disabled}>
      <SpokenHeading phrase={step === "feeling" ? "wellbeing" : `wellbeing_${step}`} text={t(`wellbeing.${questions[step]}`)} />
      <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-4">{actions()}</fieldset>
    </section>
  );
}
