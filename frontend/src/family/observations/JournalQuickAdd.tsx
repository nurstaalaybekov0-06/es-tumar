import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api } from "@/api/client";
import { overviewKey } from "@/family/recipient/useRecipientData";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

import { JOURNAL_KINDS, signalsKey, type JournalKind } from "./api";

const QUICK: readonly JournalKind[] = ["repeats_questions", "lost_things", "got_lost", "left_stove_gas", "day_night", "mood_change", "fall", "sudden_confusion"];

function localNow(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

/** Быстрые кнопки дневника (ТЗ 8.15.3): одно нажатие — запись сейчас; «Внезапная спутанность» → «Что делать дальше». */
export function JournalQuickAdd({ rid, full = false }: { rid: string; full?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [done, setDone] = useState<JournalKind | null>(null);
  const [details, setDetails] = useState(false);
  const [kind, setKind] = useState<JournalKind>("other");
  const [when, setWhen] = useState(localNow);
  const [note, setNote] = useState("");
  const [dateError, setDateError] = useState(false);
  const add = useMutation({
    mutationFn: async (body: { kind: JournalKind; occurred_at?: string; note?: string }) => {
      const { response } = await api.POST("/api/recipients/{rid}/journal", { params: { path: { rid } }, body });
      if (!response.ok) throw new Error("journal");
    },
    onMutate: () => setDone(null),
    onSuccess: async (_, { kind, occurred_at }) => {
      setDone(kind);
      if (occurred_at) {
        setNote("");
        setWhen(localNow());
      }
      const urgent = kind === "sudden_confusion";
      await Promise.all([["journal", rid], overviewKey(rid), signalsKey(rid), ["alerts", rid]].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey, refetchType: urgent ? "none" : "active" }),
      ));
      if (urgent) {
        queryClient.removeQueries({ queryKey: signalsKey(rid) });
        void navigate(`/family/${rid}/next-steps`);
      }
    },
  });
  function submitDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (add.isPending) return;
    const date = new Date(when);
    if (!Number.isFinite(date.getTime()) || when > localNow()) {
      setDateError(true);
      event.currentTarget.querySelector("input")?.focus();
      return;
    }
    setDateError(false);
    add.mutate({ kind, occurred_at: date.toISOString(), note: note.trim() || undefined });
  }
  const kinds = full ? JOURNAL_KINDS : QUICK;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {kinds.map((k) => (
          <Button key={k} variant={k === "sudden_confusion" ? "secondary" : "neutral"} size="compact" className="max-w-full whitespace-normal" disabled={add.isPending} onClick={() => add.mutate({ kind: k })}>
            + {t(`family.observations.kinds.${k}`)}
          </Button>
        ))}
      </div>
      <p className="text-sm text-ink-muted">{t("family.observations.acuteHint")}</p>
      {done && !add.isPending && <p role="status" className="font-semibold text-primary">{t("family.observations.added", { kind: t(`family.observations.kinds.${done}`) })}</p>}
      {add.isError && <ErrorState message={t("family.observations.saveError")} />}
      {full &&
        (details ? (
          <form noValidate onSubmit={submitDetails} className="flex flex-col gap-3 rounded-md border border-line bg-paper p-4">
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.entryKind")}</span>
              <select value={kind} disabled={add.isPending} onChange={(e) => setKind(e.target.value as JournalKind)} className="min-h-control w-full rounded-md border-2 border-control-line bg-paper px-3">
                {JOURNAL_KINDS.map((k) => <option key={k} value={k}>{t(`family.observations.kinds.${k}`)}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.when")}</span>
              <input type="datetime-local" value={when} required max={localNow()} disabled={add.isPending} aria-invalid={dateError}
                onChange={(e) => { setWhen(e.target.value); setDateError(false); }} className="min-h-control w-fit max-w-full rounded-md border-2 border-control-line bg-paper px-3" />
            </label>
            {dateError && <p role="alert" className="text-level-notable-fg">{t("family.observations.dateError")}</p>}
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.note")}</span>
              <textarea value={note} maxLength={500} rows={3} disabled={add.isPending} onChange={(e) => setNote(e.target.value)} className="rounded-md border-2 border-control-line bg-paper p-3" />
            </label>
            <Button type="submit" className="self-start" disabled={add.isPending}>{t("family.observations.save")}</Button>
          </form>
        ) : (
          <Button variant="quiet" className="-mx-2 w-fit" onClick={() => { setWhen(localNow()); setDetails(true); }}>{t("family.observations.details")}</Button>
        ))}
    </div>
  );
}
