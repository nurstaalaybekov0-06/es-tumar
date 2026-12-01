import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { cn } from "@/ui/cn";
import { ErrorState } from "@/ui/states";

import { IQCODE_ANSWERS, IQCODE_KEYS, questionnairesKey } from "./api";

type Answer = (typeof IQCODE_ANSWERS)[number];

/** Short IQCODE (ТЗ 8.15.1): инструкция с годом − 10, «знаю больше 10 лет», 16 пунктов с «Не знаю». */
export function IqcodeForm({ rid, name, onDone, onCancel }: { rid: string; name: string; onDone: (id: string) => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [knows, setKnows] = useState(false);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [showErrors, setShowErrors] = useState(false);
  const count = Object.keys(answers).length;
  const year = new Date().getFullYear() - 10;
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        kind: "iqcode16" as const,
        knows_10_years: true as const,
        answers: Object.fromEntries(IQCODE_KEYS.map((k) => [k, answers[k] === "dk" ? "dk" : Number(answers[k])])),
      };
      const { data, error } = await api.POST("/api/recipients/{rid}/questionnaires", { params: { path: { rid } }, body: body as never });
      if (error || !data) throw new Error("save");
      return data;
    },
    onSuccess: async (data) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: questionnairesKey(rid, "iqcode16") }),
        queryClient.invalidateQueries({ queryKey: ["overview", rid] }),
      ]);
      onDone(data.id);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setShowErrors(true);
    if (!knows || count < IQCODE_KEYS.length) return;
    save.mutate();
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      <p className="max-w-prose text-lg">{t("family.observations.instruction", { name, year })}</p>
      <div>
        <Checkbox label={t("family.observations.knows", { name })} checked={knows} onChange={(e) => setKnows(e.target.checked)} />
        {showErrors && !knows && <p className="text-sm font-semibold text-danger">{t("family.observations.knowsNeeded")}</p>}
      </div>
      <ol className="flex flex-col gap-4">
        {IQCODE_KEYS.map((key) => {
          const missing = showErrors && !answers[key];
          return (
            <li key={key}>
              <fieldset className={cn("rounded-md border bg-paper p-4", missing ? "border-2 border-danger" : "border-line")}>
                <legend className="px-1 font-semibold">
                  {key}. {t(`family.observations.items.${key}`)}
                </legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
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
                        onChange={() => setAnswers({ ...answers, [key]: value })}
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
      {showErrors && count < IQCODE_KEYS.length && <p className="font-semibold text-danger">{t("family.observations.needMore")}</p>}
      {save.isError && <ErrorState message={t("family.observations.saveError")} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={save.isPending}>{t("family.observations.submit")}</Button>
        {onCancel && <Button variant="quiet" onClick={onCancel}>{t("family.observations.cancel")}</Button>}
      </div>
    </form>
  );
}
