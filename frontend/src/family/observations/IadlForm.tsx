import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { ErrorState } from "@/ui/states";

import { IADL_ANSWERS, IADL_AREAS, questionnairesKey } from "./api";

type Answer = (typeof IADL_ANSWERS)[number];

/** Повседневные дела (ТЗ 8.15.2): 8 областей; рядом с лекарствами — объективные данные из напоминаний. */
export function IadlForm({ rid, adherence30, onDone, onCancel }: { rid: string; adherence30: number | null | undefined; onDone: () => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Partial<Record<(typeof IADL_AREAS)[number], Answer>>>({});
  const [showErrors, setShowErrors] = useState(false);
  const complete = IADL_AREAS.every((a) => answers[a]);
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/questionnaires", {
        params: { path: { rid } },
        body: { kind: "iadl8", answers } as never,
      });
      if (error || !data) throw new Error("save");
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: questionnairesKey(rid, "iadl8") }),
        queryClient.invalidateQueries({ queryKey: ["overview", rid] }),
      ]);
      onDone();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setShowErrors(true);
    if (complete) save.mutate();
  }
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {IADL_AREAS.map((area) => (
        <fieldset key={area} className={cn("rounded-md border bg-paper p-4", showErrors && !answers[area] ? "border-2 border-danger" : "border-line")}>
          <legend className="px-1 font-semibold">{t(`family.observations.areas.${area}`)}</legend>
          {area === "medication" && (
            <p className="mt-1 text-sm text-ink-muted">
              {adherence30 == null ? t("family.observations.medsNoData") : t("family.observations.medsData", { percent: `${adherence30}%` })}
            </p>
          )}
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {IADL_ANSWERS.map((value) => (
              <label key={value} className={cn("flex min-h-control cursor-pointer items-center gap-2 rounded-md border-2 px-3 text-sm", answers[area] === value ? "border-primary bg-primary-soft" : "border-control-line hover:border-ink")}>
                <input type="radio" name={`iadl-${area}`} value={value} checked={answers[area] === value} onChange={() => setAnswers({ ...answers, [area]: value })} className="size-5 shrink-0 accent-primary" />
                {t(`family.observations.iadlAnswers.${value}`)}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {showErrors && !complete && <p className="font-semibold text-danger">{t("family.observations.needMore")}</p>}
      {save.isError && <ErrorState message={t("family.observations.saveError")} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={save.isPending}>{t("family.observations.submit")}</Button>
        {onCancel && <Button variant="quiet" onClick={onCancel}>{t("family.observations.cancel")}</Button>}
      </div>
    </form>
  );
}
