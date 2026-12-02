import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import type { Schemas } from "@/api/client";
import { useRecipient } from "@/family/recipient/useRecipient";
import { relativesQuery, type Relative } from "@/family/relatives/api";
import { isLanguage, type Language } from "@/i18n";
import { Button } from "@/ui/Button";
import { buttonClass } from "@/ui/buttonClass";
import { Checkbox } from "@/ui/Checkbox";
import { ConfirmAction } from "@/ui/ConfirmAction";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { downloadCardPdf, idCardKey, idCardQuery, issueCard, MAX_CARD_PHONES, revokeCard, SHOWN_NAME_MAX, type IdCard } from "./api";
import { initialPhones, phoneRelatives } from "./cardForm";
import { CardPreview } from "./CardPreview";
import { ScanHistory } from "./ScanHistory";

type Recipient = Schemas["RecipientOut"];

/**
 * Карточка «Если я потерялся» (ТЗ 8.17): выбор имени и телефонов, строка о памяти, адрес с предупреждением,
 * предпросмотр, PDF, страница нашедшего, перевыпуск, отзыв и история. `compact` — для шага 7 мастера.
 */
export function CardWorkspace({ rid, compact = false }: { rid: string; compact?: boolean }) {
  const { t } = useTranslation();
  const recipient = useRecipient(rid);
  const relatives = useQuery(relativesQuery(rid));
  const state = useQuery(idCardQuery(rid));
  // Сообщение живёт выше формы: после перевыпуска форма пересоздаётся с новой карточкой.
  const [notice, setNotice] = useState<string | null>(null);
  if (recipient.isPending || relatives.isPending || state.isPending) return <LoadingState text={t("common.loading")} nested />;
  if (!recipient.data || !relatives.data || !state.data) {
    return (
      <ErrorState
        message={t("family.card.loadError")}
        actions={<Button onClick={() => { void recipient.refetch(); void relatives.refetch(); void state.refetch(); }}>{t("common.retry")}</Button>}
      />
    );
  }
  const card = state.data.card ?? null;
  return (
    <div className="flex flex-col gap-8">
      <CardForm
        key={card?.id ?? "new"}
        rid={rid}
        recipient={recipient.data}
        relatives={relatives.data}
        card={card}
        onNotice={setNotice}
      />
      <p role="status" className={notice ? "rounded-md bg-primary-soft px-3 py-2 font-semibold text-primary" : "sr-only"}>{notice}</p>
      {card && <CardActions rid={rid} card={card} recipient={recipient.data} />}
      {!compact && <ScanHistory scans={state.data.scans} currentId={card?.id ?? null} />}
    </div>
  );
}

function CardForm({ rid, recipient, relatives, card, onNotice }: {
  rid: string;
  recipient: Recipient;
  relatives: Relative[];
  card: IdCard | null;
  onNotice: (notice: string | null) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const available = phoneRelatives(relatives);
  const [name, setName] = useState(card?.shown_name ?? recipient.display_name.slice(0, SHOWN_NAME_MAX));
  const [phones, setPhones] = useState<string[]>(() => initialPhones(card, relatives));
  const [memory, setMemory] = useState(card?.show_memory_line ?? false);
  const [address, setAddress] = useState(card?.show_address ?? false);
  const [confirming, setConfirming] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; phones?: string }>({});
  const save = useMutation({
    mutationFn: () => issueCard(rid, { shown_name: name.trim(), phone_relative_ids: phones, show_memory_line: memory, show_address: address }),
    onSuccess: async () => {
      onNotice(t(card ? "family.card.reissued" : "family.card.saved"));
      await queryClient.invalidateQueries({ queryKey: idCardKey(rid) });
    },
  });
  const lang: Language = isLanguage(recipient.locale) ? recipient.locale : "ky";

  function toggle(id: string, checked: boolean) {
    setPhones((current) => (checked ? [...current, id].slice(0, MAX_CARD_PHONES) : current.filter((x) => x !== id)));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = {
      name: name.trim() ? undefined : t("family.card.nameRequired"),
      phones: phones.length ? undefined : t("family.card.phonesRequired"),
    };
    setErrors(found);
    onNotice(null);
    if (found.name || found.phones) return;
    if (card && !confirming) {
      setConfirming(true); // перевыпуск: старый QR перестанет работать
      return;
    }
    setConfirming(false);
    save.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-6 lg:grid-cols-[1fr_minmax(0,28rem)]">
      <div className="flex flex-col gap-5">
        <Field
          label={t("family.card.shownName")}
          hint={t("family.card.shownNameHint")}
          value={name}
          maxLength={SHOWN_NAME_MAX}
          onChange={(event) => setName(event.target.value)}
          error={errors.name}
        />
        <fieldset className="flex flex-col gap-1">
          <legend className="font-semibold">{t("family.card.phones")}</legend>
          <p className="text-sm text-ink-muted">{t("family.card.phonesHint", { count: MAX_CARD_PHONES })}</p>
          {available.length === 0 ? (
            <p className="flex flex-col gap-2 rounded-md border-2 border-apricot bg-apricot-soft px-3 py-2">
              <span className="font-semibold">{t("family.card.noPhones")}</span>
              <Link to={`/family/${rid}/relatives`} className="w-fit font-semibold text-lake underline underline-offset-4">
                {t("family.card.addRelative")}
              </Link>
            </p>
          ) : (
            available.map((relative) => {
              const checked = phones.includes(relative.id);
              return (
                <Checkbox
                  key={relative.id}
                  checked={checked}
                  disabled={!checked && phones.length >= MAX_CARD_PHONES}
                  onChange={(event) => toggle(relative.id, event.target.checked)}
                  label={<>{relative.name} · <span className="tabular-nums">{relative.phone}</span></>}
                />
              );
            })
          )}
          {errors.phones && <p className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{errors.phones}</p>}
        </fieldset>
        <div className="flex flex-col">
          <Checkbox checked={memory} onChange={(event) => setMemory(event.target.checked)} label={t("family.card.memory")} />
          <p className="pl-9 text-sm text-ink-muted">{t("family.card.memoryHint")}</p>
        </div>
        <div className="flex flex-col">
          <Checkbox
            checked={address}
            disabled={!recipient.home_address}
            onChange={(event) => setAddress(event.target.checked)}
            label={t("family.card.address")}
          />
          <p className={address ? "ml-9 rounded-md border-2 border-apricot bg-apricot-soft px-3 py-2 text-sm font-semibold" : "pl-9 text-sm text-ink-muted"}>
            {recipient.home_address ? t("family.card.addressWarning") : t("family.card.noAddress")}
          </p>
        </div>

        {confirming && (
          <div role="group" aria-label={t("family.card.reissue")} className="flex flex-col gap-3 rounded-md border-2 border-danger bg-danger-soft p-3">
            <p>{t("family.card.reissueConfirm")}</p>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" variant="danger" disabled={save.isPending}>{t("family.card.reissueAction")}</Button>
              <Button variant="neutral" onClick={() => setConfirming(false)}>{t("family.card.cancel")}</Button>
            </div>
          </div>
        )}
        {save.isError && <ErrorState message={t("family.card.saveError")} />}
        {!confirming && (
          <Button type="submit" size="lg" className="self-start max-sm:w-full" disabled={save.isPending || available.length === 0}>
            {card ? t("family.card.reissue") : t("family.card.create")}
          </Button>
        )}
      </div>
      <CardPreview
        name={name.trim()}
        phones={available.filter((r) => phones.includes(r.id)).map((r) => ({ name: r.name, phone: r.phone ?? "" }))}
        memory={memory}
        url={card?.found_url ?? null}
        lang={lang}
      />
    </form>
  );
}

function CardActions({ rid, card, recipient }: { rid: string; card: IdCard; recipient: Recipient }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [lang, setLang] = useState<Language>(isLanguage(recipient.locale) ? recipient.locale : "ky");
  const [confirming, setConfirming] = useState(false);
  const pdf = useMutation({ mutationFn: () => downloadCardPdf(rid, lang) });
  const revoke = useMutation({
    mutationFn: () => revokeCard(card.id),
    onSuccess: async () => {
      setConfirming(false);
      await queryClient.invalidateQueries({ queryKey: idCardKey(rid) });
    },
  });
  return (
    <section aria-labelledby="card-actions" className="flex flex-col gap-4 rounded-lg border border-line p-4">
      <h2 id="card-actions" className="text-xl font-semibold">{t("family.card.printTitle")}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="font-semibold">{t("family.card.pdfLang")}</span>
          <select
            value={lang}
            onChange={(event) => { if (isLanguage(event.target.value)) setLang(event.target.value); }}
            className="min-h-control rounded-md border-2 border-control-line bg-paper px-3 text-base"
          >
            <option value="ky">{t("common.language.ky")}</option>
            <option value="ru">{t("common.language.ru")}</option>
          </select>
        </label>
        <Button onClick={() => pdf.mutate()} disabled={pdf.isPending}>
          {pdf.isPending ? t("family.card.pdfLoading") : t("family.card.pdf")}
        </Button>
      </div>
      {pdf.isError && <ErrorState message={t("family.card.pdfError")} />}
      <div className="flex flex-col gap-1">
        <a href={card.found_url} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: "secondary", className: "self-start" })}>
          {t("family.card.openFound")}
        </a>
        <p className="text-sm text-ink-muted">{t("family.card.openFoundHint")}</p>
      </div>
      <ConfirmAction
        text={t("family.card.revokeConfirm")}
        action={t("family.card.revoke")}
        open={confirming}
        onOpen={() => { revoke.reset(); setConfirming(true); }}
        onConfirm={() => revoke.mutate()}
        onCancel={() => setConfirming(false)}
        busy={revoke.isPending}
        failed={revoke.isError}
      />
    </section>
  );
}
