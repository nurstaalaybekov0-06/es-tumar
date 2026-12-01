import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { overviewKey } from "@/family/recipient/useRecipientData";
import { Button } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { ErrorState } from "@/ui/states";

import { IADL_ANSWERS, IADL_AREAS, questionnairesKey, signalsKey } from "./api";

type Answer = (typeof IADL_ANSWERS)[number];

/** Повседневные дела (ТЗ 8.15.2): 8 областей; рядом с лекарствами — объективные данные из напоминаний. */
export function IadlForm({
  rid, adherence30, adherencePending, retryAdherence, onDone, onCancel,
}: {
  rid: string; adherence30: number | null | undefined; adherencePending?: boolean; retryAdherence?: () => void;
  onDone: (id: string) => void; onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Partial<Record<(typeof IADL_AREAS)[number], Answer>>>({});
  const [showErrors, setShowErrors] = useState(false);
  const id = useId();
  const missing = IADL_AREAS.find((a) => !answers[a]);
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/questionnaires", {
        params: { path: { rid } },
        body: { kind: "iadl8", answers },
      });
      if (error || !data) throw new Error("save");
      return data;
    },
    onSuccess: async (data) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: questionnairesKey(rid, "iadl8") }),
        queryClient.invalidateQueries({ queryKey: overviewKey(rid), refetchType: "none" }),
        queryClient.invalidateQueries({ queryKey: signalsKey(rid) }),
      ]);
      onDone(data.id);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setShowErrors(true);
    if (missing) {
      event.currentTarget.querySelector<HTMLElement>(`input[name="iadl-${missing}"]`)?.focus();
      return;
    }
    save.mutate();
  }
  const adherenceText = adherence30 == null
    ? t("family.observations.medsNoData")
    : t("family.observations.medsData", { percent: `${adherence30}%` });
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {IADL_AREAS.map((area) => (
        <fieldset key={area} disabled={save.isPending} aria-describedby={showErrors && !answers[area] ? `${id}-missing` : undefined} className={cn("min-w-0 rounded-md border bg-paper p-4", showErrors && !answers[area] ? "border-2 border-apricot" : "border-line")}>
          <legend className="px-1 font-semibold">{t(`family.observations.areas.${area}`)}</legend>
          {area === "medication" && (
            retryAdherence ? (
              <ErrorState className="mt-1" message={t("family.observations.medsLoadError")} actions={<Button onClick={retryAdherence}>{t("common.retry")}</Button>} />
            ) : (
              <p role="status" className="mt-1 text-sm text-ink-muted">{adherencePending ? t("common.loading") : adherenceText}</p>
            )
          )}
          <div className="mt-2 grid gap-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
            {IADL_ANSWERS.map((value) => (
              <label key={value} className={cn("flex min-h-control cursor-pointer items-center gap-2 rounded-md border-2 px-3 text-sm", answers[area] === value ? "border-primary bg-primary-soft" : "border-control-line hover:border-ink")}>
                <input type="radio" name={`iadl-${area}`} value={value} checked={answers[area] === value} aria-invalid={showErrors && !answers[area]} onChange={() => setAnswers({ ...answers, [area]: value })} className="size-5 shrink-0 accent-primary" />
                {t(`family.observations.iadlAnswers.${value}`)}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {showErrors && missing && <p id={`${id}-missing`} role="alert" className="font-semibold text-level-notable-fg">{t("family.observations.iadlNeedMore")}</p>}
      {save.isError && <ErrorState message={t("family.observations.saveError")} />}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={save.isPending}>{t("family.observations.submit")}</Button>
        {onCancel && <Button variant="quiet" disabled={save.isPending} onClick={onCancel}>{t("family.observations.cancel")}</Button>}
      </div>
    </form>
  );
}
