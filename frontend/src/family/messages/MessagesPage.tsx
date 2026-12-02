import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { useRecipient } from "@/family/recipient/useRecipient";
import { Button } from "@/ui/Button";
import { ConfirmAction } from "@/ui/ConfirmAction";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { deleteMessage, messagesKey, messagesQuery, type FamilyMessage } from "./api";
import { DayNoteForm } from "./DayNoteForm";

const DEFAULT_ZONE = "Asia/Bishkek";

/** `/family/:rid/messages` (ТЗ 6.1, 8.18.1): написать сообщение на экран и посмотреть, что прослушано. */
export function MessagesPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  const messages = useQuery(messagesQuery(rid));
  const timeZone = recipient.data?.timezone ?? DEFAULT_ZONE;
  const notes = messages.data?.filter((m) => m.kind === "day_note") ?? [];
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-semibold">{t("family.messages.title")}</h1>
        <p className="max-w-prose text-ink-muted">{t("family.messages.lead")}</p>
      </div>
      <section aria-labelledby="new-note" className="rounded-md border border-line bg-paper p-4 sm:p-6">
        <h2 id="new-note" className="mb-4 text-lg font-semibold">{t("family.messages.newTitle")}</h2>
        {recipient.isPending ? <LoadingState text={t("common.loading")} nested /> : <DayNoteForm rid={rid} timeZone={timeZone} withVoice />}
      </section>
      <section aria-labelledby="sent-notes" className="flex flex-col gap-3">
        <h2 id="sent-notes" className="text-lg font-semibold">{t("family.messages.listTitle")}</h2>
        {messages.isPending ? (
          <LoadingState text={t("common.loading")} nested />
        ) : messages.isError ? (
          <ErrorState message={t("family.messages.loadError")} actions={<Button onClick={() => void messages.refetch()}>{t("common.retry")}</Button>} />
        ) : notes.length === 0 ? (
          <EmptyState text={t("family.messages.empty")} />
        ) : (
          <ul className="flex flex-col gap-3">
            {notes.map((message) => (
              <li key={message.id}>
                <MessageCard message={message} rid={rid} timeZone={timeZone} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function MessageCard({ message, rid, timeZone }: { message: FamilyMessage; rid: string; timeZone: string }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const locale = i18n.language === "ky" ? "ky-KG" : "ru-RU";
  const day = new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "long" });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const remove = useMutation({
    mutationFn: () => deleteMessage(message.id),
    onSuccess: () => {
      queryClient.setQueryData<FamilyMessage[]>(messagesKey(rid), (list) => list?.filter((m) => m.id !== message.id));
      return queryClient.invalidateQueries({ queryKey: messagesKey(rid) });
    },
  });
  // Последний день показа: show_until — полночь после него.
  const lastDay = message.show_until ? day.format(new Date(new Date(message.show_until).getTime() - 1)) : null;
  const played = message.played_at ? new Date(message.played_at) : null;
  return (
    <article className="flex flex-col gap-2 rounded-md border border-line bg-paper p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        {message.active && <span className="rounded-sm bg-primary-soft px-2 text-sm font-semibold text-primary">{t("family.messages.onScreen")}</span>}
        <span className="text-sm text-ink-muted">
          {[message.author_name, `${day.format(new Date(message.created_at))}, ${time.format(new Date(message.created_at))}`].filter(Boolean).join(" · ")}
        </span>
      </div>
      <p className="text-lg wrap-anywhere">{message.text}</p>
      <p className="text-sm">
        {message.active && lastDay ? t("family.messages.untilDay", { date: lastDay }) : !message.active ? t("family.messages.expired") : null}
      </p>
      {message.voice_url && (
        <div className="flex flex-col gap-1 text-sm">
          <audio controls preload="none" src={message.voice_url} aria-label={t("family.messages.voice")} className="w-full max-w-md" />
          <p className={played ? "font-semibold text-primary" : "text-ink-muted"}>
            {played ? t("family.messages.played", { date: day.format(played), time: time.format(played) }) : t("family.messages.notPlayed")}
          </p>
        </div>
      )}
      <div className="pt-1">
        <ConfirmAction
          text={t("family.messages.deleteText")}
          action={t("family.messages.delete")}
          open={confirming}
          onOpen={() => {
            remove.reset();
            setConfirming(true);
          }}
          onConfirm={() => remove.mutate()}
          onCancel={() => setConfirming(false)}
          busy={remove.isPending}
          failed={remove.isError}
        />
      </div>
    </article>
  );
}
