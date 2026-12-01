import { useState } from "react";
import { useTranslation } from "react-i18next";

import { BigButton } from "../ui/BigButton";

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
  onDone,
  onPostpone,
}: {
  mode: "daily" | "screening";
  wearsGlasses: boolean;
  hearingAid: boolean;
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

  const question = (text: string) => <h1 className="text-elder-h font-semibold">{text}</h1>;
  const yesNo = (onYes: () => void, onNo: () => void) => (
    <div className="grid grid-cols-2 gap-4">
      <BigButton onClick={onYes}>{t("wellbeing.yes")}</BigButton>
      <BigButton variant="neutral" onClick={onNo}>{t("wellbeing.no")}</BigButton>
    </div>
  );

  switch (step) {
    case "feeling":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.feeling"))}
          {(["good", "so_so", "bad"] as const).map((feeling) => (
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
          ))}
        </section>
      );
    case "slept":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.slept"))}
          {yesNo(() => afterSlept(update({ slept_well: true })), () => afterSlept(update({ slept_well: false })))}
        </section>
      );
    case "glasses":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.glasses"))}
          {yesNo(() => afterGlasses(update({ glasses: true })), () => setStep("putGlasses"))}
        </section>
      );
    case "putGlasses":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.putGlasses"))}
          <BigButton onClick={() => afterGlasses(update({ glasses: true }))}>{t("wellbeing.putOn")}</BigButton>
        </section>
      );
    case "hearing":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.hearingAid"))}
          {yesNo(() => finish(update({ hearing_aid: true })), () => setStep("putHearing"))}
        </section>
      );
    case "putHearing":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.putHearing"))}
          <BigButton onClick={() => finish(update({ hearing_aid: true }))}>{t("wellbeing.putOn")}</BigButton>
        </section>
      );
    case "postpone":
      return (
        <section className="flex flex-col gap-4">
          {question(t("wellbeing.postpone"))}
          <BigButton onClick={() => onPostpone?.()}>{t("wellbeing.postponeYes")}</BigButton>
          <BigButton variant="neutral" onClick={() => onDone(context)}>{t("wellbeing.continue")}</BigButton>
        </section>
      );
  }
}
