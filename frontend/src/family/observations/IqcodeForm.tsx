import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { overviewKey } from "@/family/recipient/useRecipientData";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { cn } from "@/ui/cn";
import { ErrorState } from "@/ui/states";

import { IQCODE_ANSWERS, IQCODE_KEYS, questionnairesKey, signalsKey } from "./api";

type Answer = (typeof IQCODE_ANSWERS)[number];

/** Short IQCODE (ТЗ 8.15.1): инструкция с годом − 10, «знаю больше 10 лет», 16 пунктов с «Не знаю». */
export function IqcodeForm({ rid, name, onDone, onCancel }: { rid: string; name: string; onDone: (id: string) => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [knows, setKnows] = useState(false);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [showErrors, setShowErrors] = useState(false);
  const id = useId();
  const count = Object.keys(answers).length;
  const year = new Date().getFullYear() - 10;
  const save = useMutation({
    mutationFn: async (answers: Schemas["IqcodeIn"]["answers"]) => {
      const { data, error } = await api.POST("/api/recipients/{rid}/questionnaires", {
        params: { path: { rid } }, body: { kind: "iqcode16", knows_10_years: true, answers },
      });
      if (error || !data) throw new Error("save");
      return data;
    },
    onSuccess: async (data) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: questionnairesKey(rid, "iqcode16") }),
        queryClient.invalidateQueries({ queryKey: overviewKey(rid) }),
        queryClient.invalidateQueries({ queryKey: signalsKey(rid) }),
      ]);
      if (data.valid) onDone(data.id);
    },
  });
  const invalidResult = save.data?.valid === false;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || invalidResult) return;
    setShowErrors(true);
    const missing = IQCODE_KEYS.find((key) => !answers[key]);
    if (!knows || missing) {
      event.currentTarget.querySelector<HTMLElement>(!knows ? 'input[type="checkbox"]' : `input[name="iq-${missing}"]`)?.focus();
      return;
    }
    save.mutate(Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, value === "dk" ? "dk" : Number(value)])));
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      <p className="max-w-prose text-lg">{t("family.observations.instruction", { name, year })}</p>
      <div>
        <Checkbox label={t("family.observations.knows", { name })} checked={knows} disabled={save.isPending}
          aria-invalid={showErrors && !knows} aria-describedby={showErrors && !knows ? `${id}-knows-error` : undefined}
          onChange={(e) => setKnows(e.target.checked)} />
        {showErrors && !knows && <p id={`${id}-knows-error`} className="text-sm font-semibold text-level-notable-fg">{t("family.observations.knowsNeeded")}</p>}
      </div>
      <ol className="flex flex-col gap-4">
        {IQCODE_KEYS.map((key) => {
          const missing = showErrors && !answers[key];
          return (
            <li key={key}>
              <fieldset disabled={save.isPending} aria-describedby={missing ? `${id}-missing` : undefined} className={cn("min-w-0 rounded-md border bg-paper p-4", missing ? "border-2 border-apricot" : "border-line")}>
                <legend className="px-1 font-semibold">
                  {key}. {t(`family.observations.items.${key}`)}
                </legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
                  {IQCODE_ANSWERS.map((value) => (
                    <label
                      key={value}
                      className={cn(
                        "flex min-h-control cursor-pointer items-center gap-2 rounded-md border-2 px-3 text-sm",
                        answers[key] === value ? "border-primary bg-primary-soft" : "border-control-line hover:border-ink",
                      )}
                    >
                      <input
                        type="radio"
                        name={`iq-${key}`}
                        value={value}
                        checked={answers[key] === value}
                        aria-invalid={missing}
                        onChange={() => {
                          if (invalidResult) save.reset();
                          setAnswers({ ...answers, [key]: value });
                        }}
                        className="size-5 shrink-0 accent-primary"
                      />
                      {t(`family.observations.answers.${value}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>
      <p role="status" className="font-semibold">{t("family.observations.answered", { count })}</p>
      {showErrors && count < IQCODE_KEYS.length && <p id={`${id}-missing`} role="alert" className="font-semibold text-level-notable-fg">{t("family.observations.needMore")}</p>}
      {invalidResult && <ErrorState message={t("family.observations.tooManyUnknown")} />}
      {save.isError && <ErrorState message={t("family.observations.saveError")} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={save.isPending || invalidResult}>{t("family.observations.submit")}</Button>
        {onCancel && <Button variant="quiet" disabled={save.isPending} onClick={onCancel}>{t("family.observations.cancel")}</Button>}
      </div>
    </form>
  );
}
