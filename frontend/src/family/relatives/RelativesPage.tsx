import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { Button } from "@/ui/Button";
import { ConfirmAction } from "@/ui/ConfirmAction";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { deleteRelative, relativesKey, relativesQuery, type Relative } from "./api";
import { RelativeForm } from "./RelativeForm";

/** `/family/:rid/relatives` (ТЗ 6.1, 8.10.1): родные — для «Позвонить», SOS и карточки; фото — задача 8.1. */
export function RelativesPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const relatives = useQuery(relativesQuery(rid));
  const [editing, setEditing] = useState<Relative | "new" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (editing || !returnFocus.current) return;
    returnFocus.current = false;
    addButton.current?.focus();
  }, [editing]);

  function close(message: string | null) {
    returnFocus.current = true;
    setNotice(message);
    setEditing(null);
  }

  const list = relatives.data ?? [];
  const noEmergency = relatives.isSuccess && list.length > 0 && !list.some((r) => r.is_emergency);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-2xl font-semibold">{t("family.relatives.title")}</h1>
          <p className="max-w-prose text-ink-muted">{t("family.relatives.lead")}</p>
        </div>
        {!editing && relatives.isSuccess && (
          <Button ref={addButton} onClick={() => { setNotice(null); setEditing("new"); }}>+ {t("family.relatives.add")}</Button>
        )}
      </div>
      <p role="status" className={notice ? "rounded-md bg-primary-soft px-3 py-2 font-semibold text-primary" : "sr-only"}>{notice}</p>

      {editing ? (
        <RelativeForm
          key={editing === "new" ? "new" : editing.id}
          rid={rid}
          relative={editing === "new" ? null : editing}
          nextOrder={list.reduce((max, r) => Math.max(max, r.sort_order + 1), 0)}
          onDone={() => close(t("family.relatives.saved"))}
          onCancel={() => close(null)}
        />
      ) : relatives.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : relatives.isError ? (
        <ErrorState message={t("family.relatives.loadError")} actions={<Button onClick={() => void relatives.refetch()}>{t("common.retry")}</Button>} />
      ) : list.length === 0 ? (
        <EmptyState text={t("family.relatives.empty")} />
      ) : (
        <>
          {noEmergency && <p className="rounded-md border-2 border-apricot bg-apricot-soft px-4 py-3 font-semibold">{t("family.relatives.noEmergency")}</p>}
          <ul className="grid gap-4 lg:grid-cols-2">
            {list.map((relative) => (
              <li key={relative.id} className="min-w-0">
                <RelativeCard
                  relative={relative}
                  rid={rid}
                  onEdit={() => { setNotice(null); setEditing(relative); }}
                  onDeleted={() => { setNotice(t("family.relatives.deleted")); addButton.current?.focus(); }}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function RelativeCard({ relative, rid, onEdit, onDeleted }: { relative: Relative; rid: string; onEdit: () => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => deleteRelative(relative.id),
    onSuccess: async () => {
      queryClient.setQueryData<Relative[]>(relativesKey(rid), (list) => list?.filter((r) => r.id !== relative.id));
      onDeleted();
      await queryClient.invalidateQueries({ queryKey: relativesKey(rid) });
    },
  });
  return (
    <article aria-labelledby={`relative-${relative.id}`} className="flex h-full flex-col gap-2 rounded-md border border-line bg-paper p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`relative-${relative.id}`} className="text-lg font-semibold wrap-anywhere">{relative.name}</h2>
        <span className="text-ink-muted">{t(`family.relatives.relations.${relative.relation}`)}</span>
        {relative.is_emergency && <span className="rounded-sm bg-apricot-soft px-2 text-sm font-semibold">{t("family.relatives.emergencyBadge")}</span>}
      </div>
      {relative.phone ? (
        <a href={`tel:${relative.phone.replace(/[^\d+]/g, "")}`} className="w-fit rounded-sm font-semibold text-lake underline underline-offset-4 tabular-nums hover:text-ink">{relative.phone}</a>
      ) : (
        <p className="text-sm text-ink-muted">{t("family.relatives.noPhone")}</p>
      )}
      {relative.note && <p className="wrap-anywhere">{relative.note}</p>}
      <div className="mt-auto flex flex-wrap items-start gap-2 pt-2">
        <Button variant="neutral" size="compact" onClick={onEdit} disabled={remove.isPending}>{t("family.relatives.edit")}</Button>
        <ConfirmAction
          text={t("family.relatives.deleteText", { name: relative.name })}
          action={t("family.relatives.delete")}
          open={confirming}
          onOpen={() => { remove.reset(); setConfirming(true); }}
          onConfirm={() => remove.mutate()}
          onCancel={() => setConfirming(false)}
          busy={remove.isPending}
          failed={remove.isError}
        />
      </div>
    </article>
  );
}
