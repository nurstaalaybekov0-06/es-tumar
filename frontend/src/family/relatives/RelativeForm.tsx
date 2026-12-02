import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { ApiFailure } from "@/family/reminders/api";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { cn } from "@/ui/cn";
import { Field } from "@/ui/Field";
import { ErrorState } from "@/ui/states";

import { createRelative, patchRelative, RELATIONS, relativesKey, type Relation, type Relative } from "./api";

const NAME_MAX = 80;
const NOTE_MAX = 300;
const PHONE = /^([+() -]*[0-9][0-9+() -]*)?$/; // как `Phone` на сервере

type Errors = Partial<Record<"name" | "relation" | "phone" | "consent", string>>;

/** Форма родного без фото (ТЗ 8.10.1, задача 5.0): имя, кем приходится, телефон, экстренный, «что сказать». */
export function RelativeForm({ rid, relative, nextOrder, onDone, onCancel }: {
  rid: string;
  relative: Relative | null;
  nextOrder: number;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [name, setName] = useState(relative?.name ?? "");
  const [relation, setRelation] = useState<Relation | "">(relative?.relation ?? "");
  const [phone, setPhone] = useState(relative?.phone ?? "");
  const [emergency, setEmergency] = useState(relative?.is_emergency ?? false);
  const [note, setNote] = useState(relative?.note ?? "");
  const [consent, setConsent] = useState(relative !== null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const errors: Errors = {};
  if (!name.trim()) errors.name = t("family.relatives.errors.name");
  if (!relation) errors.relation = t("family.relatives.errors.relation");
  if (!PHONE.test(phone.trim()) || phone.trim().length > 32) errors.phone = t("family.relatives.errors.phone");
  else if (emergency && !phone.trim()) errors.phone = t("family.relatives.errors.phoneRequired");
  if (!consent) errors.consent = t("family.relatives.errors.consent");
  const shown: Errors = showErrors ? errors : {};

  const save = useMutation({
    mutationFn: () => {
      const fields = { name: name.trim(), relation: relation as Relation, phone: phone.trim() || null, is_emergency: emergency, note: note.trim() || null };
      return relative
        ? patchRelative(relative.id, fields)
        : createRelative(rid, { ...fields, sort_order: nextOrder, consent_confirmed: true });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: relativesKey(rid) });
      onDone();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setShowErrors(true);
    const first = (["name", "relation", "phone", "consent"] as const).find((field) => errors[field]);
    if (first) {
      document.getElementById(`${id}-${first}`)?.focus();
      return;
    }
    save.mutate();
  }

  const notFound = save.error instanceof ApiFailure && save.error.status === 404;
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 id={`${id}-heading`} ref={heading} tabIndex={-1} className="font-display text-xl font-semibold">
        {t(relative ? "family.relatives.editTitle" : "family.relatives.newTitle")}
      </h2>
      <form noValidate onSubmit={submit} className="flex flex-col gap-5">
        <fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-5">
          <Field id={`${id}-name`} label={t("family.relatives.name")} value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} error={shown.name} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-relation`} className="font-semibold">{t("family.relatives.relation")}</label>
            <select
              id={`${id}-relation`}
              value={relation}
              aria-invalid={shown.relation ? true : undefined}
              aria-describedby={shown.relation ? `${id}-relation-error` : undefined}
              onChange={(e) => setRelation(e.target.value as Relation | "")}
              className={cn("min-h-control max-w-sm rounded-md border-2 border-control-line bg-paper px-3 text-base hover:border-ink", shown.relation && "border-ink")}
            >
              <option value="">{t("family.relatives.relationPick")}</option>
              {RELATIONS.map((value) => <option key={value} value={value}>{t(`family.relatives.relations.${value}`)}</option>)}
            </select>
            {shown.relation && <p id={`${id}-relation-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{shown.relation}</p>}
          </div>
          <Field id={`${id}-phone`} label={t("family.relatives.phone")} type="tel" inputMode="tel" autoComplete="tel" value={phone} maxLength={32} placeholder="+996 555 123 456" onChange={(e) => setPhone(e.target.value)} error={shown.phone} className="max-w-sm" />
          <Checkbox
            label={<><span className="font-semibold">{t("family.relatives.emergency")}</span><span className="block text-sm text-ink-muted">{t("family.relatives.emergencyHint")}</span></>}
            checked={emergency}
            onChange={(e) => setEmergency(e.target.checked)}
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-note`} className="font-semibold">{t("family.relatives.note")}</label>
            <p id={`${id}-note-hint`} className="text-sm text-ink-muted">{t("family.relatives.noteHint")}</p>
            <textarea
              id={`${id}-note`}
              value={note}
              rows={2}
              maxLength={NOTE_MAX}
              aria-describedby={`${id}-note-hint`}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-md border-2 border-control-line bg-paper px-3 py-2 text-base hover:border-ink"
            />
          </div>
          {!relative && (
            <div className="flex flex-col gap-1">
              <Checkbox
                id={`${id}-consent`}
                label={t("family.relatives.consent")}
                checked={consent}
                aria-invalid={shown.consent ? true : undefined}
                aria-describedby={shown.consent ? `${id}-consent-error` : undefined}
                onChange={(e) => setConsent(e.target.checked)}
              />
              {shown.consent && <p id={`${id}-consent-error`} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{shown.consent}</p>}
            </div>
          )}
        </fieldset>
        {save.isError && <ErrorState message={t(notFound ? "family.relatives.errors.notFound" : "family.relatives.errors.save")} />}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={save.isPending}>{t(save.isPending ? "family.relatives.saving" : "family.relatives.save")}</Button>
          <Button variant="neutral" onClick={onCancel} disabled={save.isPending}>{t("family.relatives.cancel")}</Button>
        </div>
      </form>
    </section>
  );
}
