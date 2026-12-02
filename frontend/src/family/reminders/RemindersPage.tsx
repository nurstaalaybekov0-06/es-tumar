import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { useRecipient } from "@/family/recipient/useRecipient";
import { overviewKey } from "@/family/recipient/useRecipientData";
import { KIND_ICONS } from "@/lib/reminderKinds";
import { Button } from "@/ui/Button";
import { ConfirmAction } from "@/ui/ConfirmAction";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { deleteReminder, patchReminder, reminderEventsKey, reminderEventsQuery, remindersKey, remindersQuery, type Reminder } from "./api";
import { ALL_DAYS } from "./form";
import { HistoryGrid } from "./HistoryGrid";
import { ReminderForm } from "./ReminderForm";

const DEFAULT_ZONE = "Asia/Bishkek"; // ТЗ 8.7.3: пояс по умолчанию

/** `/family/:rid/reminders` (ТЗ 6.1, 8.7): список, форма, история за 14 дней, соблюдение режима. */
export function RemindersPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  const reminders = useQuery(remindersQuery(rid));
  const events = useQuery(reminderEventsQuery(rid));
  const [editing, setEditing] = useState<Reminder | "new" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const timeZone = recipient.data?.timezone ?? DEFAULT_ZONE;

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

  function deleted() {
    setNotice(t("family.reminders.deleted"));
    addButton.current?.focus();
  }

  function open(target: Reminder | "new") {
    setNotice(null);
    setEditing(target);
  }

  const pct = (value: number | null | undefined) => (value == null ? t("family.reminders.noData") : `${value}%`);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">{t("family.reminders.title")}</h1>
        {!editing && reminders.isSuccess && (
          <Button ref={addButton} onClick={() => open("new")}>+ {t("family.reminders.add")}</Button>
        )}
      </div>
      <p role="status" className={notice ? "rounded-md bg-primary-soft px-3 py-2 font-semibold text-primary" : "sr-only"}>{notice}</p>

      {editing ? (
        <ReminderForm
          key={editing === "new" ? "new" : editing.id}
          rid={rid}
          reminder={editing === "new" ? null : editing}
          timeZone={timeZone}
          onDone={() => close(t("family.reminders.saved"))}
          onCancel={() => close(null)}
        />
      ) : (
        <>
          {events.isSuccess && (
            <section aria-labelledby="adherence-title" className="rounded-md border border-line bg-paper p-4 sm:p-5">
              <h2 id="adherence-title" className="text-lg font-semibold">{t("family.reminders.adherenceTitle")}</h2>
              <p className="mt-1 text-lg">{t("family.reminders.adherenceText", { week: pct(events.data.adherence_7d), month: pct(events.data.adherence_30d) })}</p>
              <p className="mt-1 text-sm text-ink-muted">{t("family.reminders.adherenceHint")}</p>
            </section>
          )}

          {reminders.isPending ? (
            <LoadingState text={t("common.loading")} nested />
          ) : reminders.isError ? (
            <ErrorState message={t("family.reminders.loadError")} actions={<Button onClick={() => void reminders.refetch()}>{t("common.retry")}</Button>} />
          ) : reminders.data.length === 0 ? (
            <EmptyState text={t("family.reminders.empty")} />
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {reminders.data.map((reminder) => (
                <li key={reminder.id} className="min-w-0">
                  <ReminderCard reminder={reminder} rid={rid} onEdit={() => open(reminder)} onDeleted={deleted} />
                </li>
              ))}
            </ul>
          )}

          {events.isPending || recipient.isPending ? (
            <LoadingState text={t("common.loading")} nested />
          ) : events.isError ? (
            <ErrorState message={t("family.reminders.loadError")} actions={<Button onClick={() => void events.refetch()}>{t("common.retry")}</Button>} />
          ) : (
            <HistoryGrid events={events.data.events} timeZone={timeZone} rid={rid} />
          )}
        </>
      )}
    </div>
  );
}

function ReminderCard({ reminder, rid, onEdit, onDeleted }: { reminder: Reminder; rid: string; onEdit: () => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: remindersKey(rid) }),
      queryClient.invalidateQueries({ queryKey: reminderEventsKey(rid) }),
      queryClient.invalidateQueries({ queryKey: overviewKey(rid) }),
    ]);
  const toggle = useMutation({
    mutationFn: () => patchReminder(reminder.id, { active: !reminder.active }),
    onSuccess: (saved) => {
      queryClient.setQueryData<Reminder[]>(remindersKey(rid), (list) => list?.map((r) => (r.id === saved.id ? saved : r)));
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteReminder(reminder.id),
    onSuccess: async () => {
      queryClient.setQueryData<Reminder[]>(remindersKey(rid), (list) => list?.filter((r) => r.id !== reminder.id));
      onDeleted();
      await refresh();
    },
  });
  const days = reminder.days_of_week.length === ALL_DAYS.length
    ? t("family.reminders.everyDay")
    : reminder.days_of_week.map((d) => t(`family.reminders.daysShort.${d}`)).join(", ");
  const busy = toggle.isPending || remove.isPending;
  return (
    <article aria-labelledby={`reminder-${reminder.id}`} className="flex h-full flex-col gap-3 rounded-md border border-line bg-paper p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="text-3xl leading-none">{KIND_ICONS[reminder.kind]}</span>
        <div className="min-w-0 flex-1 wrap-anywhere">
          <h2 id={`reminder-${reminder.id}`} className="text-lg font-semibold">{reminder.title}</h2>
          <p className="text-sm text-ink-muted">
            {t(`family.reminders.kinds.${reminder.kind}`)}
            {!reminder.active && <span className="ms-2 rounded-sm bg-apricot-soft px-1.5 font-semibold text-ink">{t("family.reminders.paused")}</span>}
          </p>
        </div>
        {reminder.photo_url && (
          <img src={reminder.photo_url} alt={t("family.reminders.photoAlt", { title: reminder.title })} width={72} height={72} loading="lazy" className="size-18 shrink-0 rounded-md border border-line object-cover" />
        )}
      </div>
      {reminder.dose_note && <p className="wrap-anywhere">{reminder.dose_note}</p>}
      {reminder.drugs.length > 0 && (
        <div className="text-sm">
          <h3 className="font-semibold">{t("family.reminders.drugsTitle")}</h3>
          <ul className="list-disc ps-5 wrap-anywhere">
            {reminder.drugs.map((drug, index) => (
              <li key={`${drug.name}-${index}`}>{drug.dose ? `${drug.name} — ${drug.dose}` : drug.name}</li>
            ))}
          </ul>
        </div>
      )}
      <ul className="flex flex-wrap gap-2" aria-label={t("family.reminders.form.times")}>
        {reminder.times.map((time) => (
          <li key={time} className="rounded-full bg-sage px-3 py-0.5 font-semibold tabular-nums">{time}</li>
        ))}
      </ul>
      <p className="text-sm">
        {days}
        {" · "}
        {reminder.requires_confirmation ? t("family.reminders.confirmOn", { minutes: reminder.escalate_after_min }) : t("family.reminders.confirmOff")}
      </p>
      {reminder.voice_url && (
        <div className="flex flex-col gap-1 text-sm">
          <span id={`voice-${reminder.id}`} className="font-semibold">{t("family.reminders.voice")}</span>
          <audio controls preload="none" src={reminder.voice_url} aria-labelledby={`voice-${reminder.id}`} className="w-full" />
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-start gap-2 pt-2">
        <Button variant="neutral" size="compact" onClick={onEdit} disabled={busy}>{t("family.reminders.edit")}</Button>
        <Button variant="neutral" size="compact" onClick={() => toggle.mutate()} disabled={busy}>
          {t(reminder.active ? "family.reminders.pause" : "family.reminders.resume")}
        </Button>
        <ConfirmAction
          text={t("family.reminders.deleteText", { title: reminder.title })}
          action={t("family.reminders.delete")}
          open={confirmingDelete}
          onOpen={() => {
            remove.reset();
            setConfirmingDelete(true);
          }}
          onConfirm={() => remove.mutate()}
          onCancel={() => setConfirmingDelete(false)}
          busy={busy}
          failed={remove.isError}
        />
      </div>
      {toggle.isError && <p role="alert" className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold">{t("family.reminders.actionError")}</p>}
    </article>
  );
}
