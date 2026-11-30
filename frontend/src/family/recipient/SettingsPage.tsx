import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { meQuery } from "@/family/queries";
import { formatAgo } from "@/lib/time";
import { Button } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { PairingPanel } from "./PairingPanel";
import { AboutFields, PersonFields } from "./ProfileFields";
import { profileFromRecipient, profilePayload, validateProfile, type ProfileErrors } from "./profileForm";
import { SupportLevelPicker } from "./SupportLevelPicker";
import type { SupportLevel } from "./supportLevels";
import { educationKey } from "./education";
import { useExpired } from "./useExpired";
import { devicesQuery, recipientKey, useRecipient } from "./useRecipient";

type Recipient = Schemas["RecipientOut"];

/** `/family/:rid/settings` (ТЗ 6.1): профиль, режим, телефоны, круг заботы, опасная зона. */
export function SettingsPage() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <h1 className="font-display text-2xl font-semibold sm:text-3xl">
        {t("family.settings.title")}
        {recipient.data && <span className="block text-xl wrap-anywhere text-ink-muted">{recipient.data.display_name}</span>}
      </h1>
      {recipient.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : recipient.isError ? (
        <ErrorState message={t("family.settings.loadError")} actions={<Button onClick={() => void recipient.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <div key={rid} className="flex flex-col gap-10">
          <ProfileSection recipient={recipient.data} />
          <SupportSection recipient={recipient.data} />
          <DevicesSection rid={rid} />
          <CircleSection recipient={recipient.data} />
          {recipient.data.role === "owner" && <DangerSection recipient={recipient.data} />}
        </div>
      )}
    </div>
  );
}

function Section({ title, children, headingRef }: { title: string; children: ReactNode; headingRef?: Ref<HTMLHeadingElement> }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function usePatch(rid: string) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: rid },
    mutationFn: async (body: Schemas["RecipientPatch"]) => {
      const { data, error } = await api.PATCH("/api/recipients/{rid}", { params: { path: { rid } }, body });
      if (error || !data) throw new Error("patch");
      return data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(recipientKey(rid), data);
      void queryClient.invalidateQueries({ queryKey: ["recipients"] });
    },
  });
}

function Saved({ show }: { show: boolean }) {
  const { t } = useTranslation();
  return show ? (
    <p role="status" className="font-semibold text-primary">
      {t("family.settings.saved")}
    </p>
  ) : null;
}

function ProfileSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const [form, setForm] = useState(() => profileFromRecipient(recipient));
  const [errors, setErrors] = useState<ProfileErrors>({});
  const fields = useRef<HTMLFormElement>(null);
  const patch = usePatch(recipient.id);
  useLayoutEffect(() => {
    if (Object.keys(errors).length) fields.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
  }, [errors]);
  function change(next: typeof form) {
    setForm(next);
    patch.reset();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateProfile(form, "about");
    setErrors(found);
    if (Object.keys(found).length) return;
    const { education_years, ...profile } = profilePayload(form);
    // Категория округляет годы только при выборе нового варианта.
    patch.mutate(form.education === educationKey(recipient.education_years) ? profile : { ...profile, education_years });
  }
  return (
    <Section title={t("family.settings.profile")}>
      <form ref={fields} noValidate onSubmit={submit}>
        <fieldset disabled={patch.isPending} className="flex min-w-0 flex-col gap-8">
          <AboutFields form={form} onChange={change} errors={errors} />
          <PersonFields form={form} onChange={change} errors={errors} />
          {patch.isError && <ErrorState message={t("family.settings.saveError")} />}
          <div className="flex flex-wrap items-center gap-4">
            <Button type="submit">{t("family.settings.saveProfile")}</Button>
            <Saved show={patch.isSuccess} />
          </div>
        </fieldset>
      </form>
    </Section>
  );
}

function SupportSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const [level, setLevel] = useState<SupportLevel>(recipient.support_level);
  const patch = usePatch(recipient.id);
  return (
    <Section title={t("family.support.title")}>
      <p>
        {t("family.settings.supportCurrent", { level: t(`family.support.levels.${recipient.support_level}.title`) })}.{" "}
        <span className="text-ink-muted">{t("family.settings.supportNote")}</span>
      </p>
      <fieldset disabled={patch.isPending} className="min-w-0">
        <SupportLevelPicker value={level} onChange={(value) => { setLevel(value); patch.reset(); }} showHint={false} />
      </fieldset>
      {patch.isError && <ErrorState message={t("family.settings.saveError")} />}
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={level === recipient.support_level || patch.isPending} onClick={() => patch.mutate({ support_level: level })}>
          {t("family.settings.supportSave")}
        </Button>
        <Saved show={patch.isSuccess && !patch.isPending} />
      </div>
    </Section>
  );
}

function ConfirmAction({ text, action, open, onOpen, onConfirm, onCancel, busy, failed }: {
  text: string;
  action: string;
  open: boolean;
  onOpen: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
  failed: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [open]);
  function cancel() {
    restoreFocus.current = true;
    onCancel();
  }
  return (
    <>
      <div hidden={open}>
        <Button ref={trigger} variant="neutral" size="compact" onClick={onOpen} disabled={busy}>
          {action}
        </Button>
      </div>
      {open && (
        <div
          role="group"
          aria-labelledby={id}
          className="flex flex-col gap-3 rounded-md border-2 border-danger bg-danger-soft p-3"
          onKeyDown={(event) => { if (event.key === "Escape" && !busy) cancel(); }}
        >
          <p id={id}>{text}</p>
          {failed && <ErrorState message={t("common.error")} />}
          <div className="flex flex-wrap gap-2">
            <Button variant="neutral" size="compact" onClick={cancel} disabled={busy} autoFocus>
              {t("family.settings.cancel")}
            </Button>
            <Button variant="danger" size="compact" onClick={onConfirm} disabled={busy}>
              {action}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function DevicesSection({ rid }: { rid: string }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const devices = useQuery(devicesQuery(rid));
  const revoke = useMutation({
    mutationFn: async (deviceId: string) => {
      const { response } = await api.DELETE("/api/recipients/{rid}/devices/{device_id}", {
        params: { path: { rid, device_id: deviceId } },
      });
      if (!response.ok && response.status !== 404) throw new Error("revoke");
    },
    onSuccess: async () => {
      heading.current?.focus();
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["devices", rid] });
    },
  });
  return (
    <Section title={t("family.settings.devices")} headingRef={heading}>
      {devices.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : !devices.data ? (
        <ErrorState message={t("common.error")} actions={<Button onClick={() => void devices.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <>
          {devices.data.length === 0 ? (
            <p className="text-ink-muted">{t("family.settings.noDevices")}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {devices.data.map((d) => (
                <li key={d.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 wrap-anywhere">
                    <p className="font-semibold">{d.label || t("family.settings.deviceUnnamed")}</p>
                    <p className="text-sm text-ink-muted">
                      {d.last_seen_at
                        ? t("family.settings.deviceSeen", { time: formatAgo(new Date(d.last_seen_at), i18n.language) })
                        : t("family.settings.deviceNeverSeen")}
                    </p>
                  </div>
                  <ConfirmAction
                    text={t("family.settings.disconnectConfirm")}
                    action={t("family.settings.disconnect")}
                    open={confirming === d.id}
                    onOpen={() => { revoke.reset(); setConfirming(d.id); }}
                    onConfirm={() => revoke.mutate(d.id)}
                    onCancel={() => setConfirming(null)}
                    busy={revoke.isPending}
                    failed={revoke.isError}
                  />
                </li>
              ))}
            </ul>
          )}
          <PairingPanel rid={rid} />
        </>
      )}
    </Section>
  );
}

function CircleSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const rid = recipient.id;
  const isOwner = recipient.role === "owner";
  const [confirming, setConfirming] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const me = useQuery(meQuery);
  const members = useQuery({
    queryKey: ["members", rid],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/api/recipients/{rid}/members", { params: { path: { rid } }, signal });
      if (error || !data) throw new Error("members");
      return data;
    },
  });
  const remove = useMutation({
    mutationFn: async (userId: string) => {
      const { response } = await api.DELETE("/api/recipients/{rid}/members/{user_id}", {
        params: { path: { rid, user_id: userId } },
      });
      if (!response.ok && response.status !== 404) throw new Error("remove");
    },
    onSuccess: async () => {
      heading.current?.focus();
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["members", rid] });
    },
  });
  return (
    <Section title={t("family.settings.circle")} headingRef={heading}>
      {isOwner && me.isError && !me.data && (
        <ErrorState message={t("common.error")} actions={<Button onClick={() => void me.refetch()}>{t("common.retry")}</Button>} />
      )}
      {members.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : members.isError ? (
        <ErrorState message={t("common.error")} actions={<Button onClick={() => void members.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {members.data.map((m) => {
            const self = m.user_id === me.data?.id;
            return (
              <li key={m.user_id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 wrap-anywhere">
                  <p className="font-semibold">
                    {m.full_name ?? "—"}
                    {self && <span className="font-normal text-ink-muted"> · {t("family.settings.you")}</span>}
                  </p>
                  <p className="text-sm text-ink-muted">
                    {t(m.role === "owner" ? "family.settings.owner" : "family.settings.member")}
                    {m.relation ? ` · ${m.relation}` : ""}
                  </p>
                </div>
                {isOwner && me.data && !self && m.role === "member" && (
                  <ConfirmAction
                    text={t("family.settings.removeConfirm", { name: m.full_name ?? "" })}
                    action={t("family.settings.remove")}
                    open={confirming === m.user_id}
                    onOpen={() => { remove.reset(); setConfirming(m.user_id); }}
                    onConfirm={() => remove.mutate(m.user_id)}
                    onCancel={() => setConfirming(null)}
                    busy={remove.isPending}
                    failed={remove.isError}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {isOwner && <InviteActions rid={rid} />}
    </Section>
  );
}

function InviteActions({ rid }: { rid: string }) {
  const { t } = useTranslation();
  const invite = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/invites", { params: { path: { rid } } });
      if (error || !data) throw new Error("invite");
      return data;
    },
  });
  return (
    <div className="flex flex-col gap-3">
      {invite.data && <InviteLink key={invite.data.url} invite={invite.data} />}
      {invite.isError && <ErrorState message={t("common.error")} />}
      <Button variant={invite.data ? "quiet" : "secondary"} className="self-start" onClick={() => invite.mutate()} disabled={invite.isPending}>
        {t(invite.data ? "family.settings.inviteNew" : "family.settings.invite")}
      </Button>
    </div>
  );
}

function InviteLink({ invite }: { invite: Schemas["InviteOut"] }) {
  const { t, i18n } = useTranslation();
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null);
  const deadline = Date.parse(invite.expires_at);
  const expired = useExpired(deadline);
  const until = new Intl.DateTimeFormat(i18n.language === "ky" ? ["ky-KG", "ru-RU"] : "ru-RU", {
    dateStyle: "long", timeStyle: "short", hourCycle: "h23",
  }).format(deadline);
  async function copy() {
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  if (expired) return <p role="status">{t("family.settings.inviteExpired")}</p>;
  return (
    <>
      <Field label={t("family.settings.inviteLink")} readOnly value={invite.url} autoFocus onFocus={(e) => e.currentTarget.select()} hint={t("family.settings.inviteExpires", { time: until })} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => void copy()}>{t("family.settings.copy")}</Button>
        {copyState === "copied" && <p role="status" className="font-semibold text-primary">{t("family.settings.copied")}</p>}
        {copyState === "failed" && <ErrorState message={t("family.settings.copyError")} />}
      </div>
    </>
  );
}

function normalizeName(name: string) {
  return name.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();
}

function DangerSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    scope: { id: recipient.id },
    mutationFn: async () => {
      const { response } = await api.DELETE("/api/recipients/{rid}", { params: { path: { rid: recipient.id } } });
      if (!response.ok) throw new Error("delete");
    },
    onSuccess: () => {
      navigate("/family", { replace: true });
      const rid = recipient.id;
      queryClient.removeQueries({ queryKey: recipientKey(rid) });
      queryClient.removeQueries({ queryKey: devicesQuery(rid).queryKey });
      queryClient.removeQueries({ queryKey: ["members", rid] });
      queryClient.removeQueries({ queryKey: ["pairing-devices", rid] });
      queryClient.setQueryData<Schemas["RecipientListItem"][]>(["recipients"], (list) => list?.filter((item) => item.id !== rid));
      void queryClient.invalidateQueries({ queryKey: ["recipients"] });
    },
  });
  const normalized = normalizeName(typed);
  const matches = normalized !== "" && normalized === normalizeName(recipient.display_name);
  return (
    <section className="flex flex-col gap-4 rounded-md border-2 border-danger p-4 wrap-anywhere sm:p-6">
      <h2 className="text-xl font-semibold text-danger">{t("family.settings.danger")}</h2>
      <h3 className="font-semibold">{t("family.settings.deleteTitle")}</h3>
      <p>{t("family.settings.deleteText")}</p>
      <Field
        label={t("family.settings.deleteType", { name: recipient.display_name })}
        autoComplete="off"
        value={typed}
        disabled={remove.isPending}
        onChange={(e) => { setTyped(e.target.value); remove.reset(); }}
        className="max-w-sm"
      />
      {remove.isError && <ErrorState message={t("family.settings.deleteError")} />}
      <Button variant="danger" className="self-start" disabled={!matches || remove.isPending} onClick={() => remove.mutate()}>
        {t("family.settings.delete")}
      </Button>
    </section>
  );
}
