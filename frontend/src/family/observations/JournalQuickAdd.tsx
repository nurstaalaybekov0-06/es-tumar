import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

import { JOURNAL_KINDS, type JournalKind } from "./api";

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
  const add = useMutation({
    mutationFn: async (body: { kind: JournalKind; occurred_at?: string; note?: string }) => {
      const { error } = await api.POST("/api/recipients/{rid}/journal", { params: { path: { rid } }, body });
      if (error) throw new Error("journal");
      return body.kind;
    },
    onSuccess: async (saved) => {
      setDone(saved);
      setNote("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["journal", rid] }),
        queryClient.invalidateQueries({ queryKey: ["overview", rid] }),
      ]);
      if (saved === "sudden_confusion") navigate(`/family/${rid}/next-steps`);
    },
  });
  function submitDetails(event: FormEvent) {
    event.preventDefault();
    add.mutate({ kind, occurred_at: new Date(when).toISOString(), note: note.trim() || undefined });
  }
  const kinds = full ? JOURNAL_KINDS : QUICK;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {kinds.map((k) => (
          <Button key={k} variant={k === "sudden_confusion" ? "secondary" : "neutral"} size="compact" disabled={add.isPending} onClick={() => add.mutate({ kind: k })}>
            + {t(`family.observations.kinds.${k}`)}
          </Button>
        ))}
      </div>
      <p className="text-sm text-ink-muted">{t("family.observations.acuteHint")}</p>
      {done && !add.isPending && <p role="status" className="font-semibold text-primary">{t("family.observations.added", { kind: t(`family.observations.kinds.${done}`) })}</p>}
      {add.isError && <ErrorState message={t("family.observations.saveError")} />}
      {full &&
        (details ? (
          <form onSubmit={submitDetails} className="flex flex-col gap-3 rounded-md border border-line bg-paper p-4">
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.filter")}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as JournalKind)} className="min-h-control rounded-md border-2 border-control-line bg-paper px-3">
                {JOURNAL_KINDS.map((k) => <option key={k} value={k}>{t(`family.observations.kinds.${k}`)}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.when")}</span>
              <input type="datetime-local" value={when} max={localNow()} onChange={(e) => setWhen(e.target.value)} className="min-h-control w-fit rounded-md border-2 border-control-line bg-paper px-3" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-semibold">{t("family.observations.note")}</span>
              <textarea value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} className="rounded-md border-2 border-control-line bg-paper p-3" />
            </label>
            <Button type="submit" className="self-start" disabled={add.isPending}>{t("family.observations.save")}</Button>
          </form>
        ) : (
          <Button variant="quiet" className="-mx-2 w-fit" onClick={() => setDetails(true)}>{t("family.observations.details")}</Button>
        ))}
    </div>
  );
}
