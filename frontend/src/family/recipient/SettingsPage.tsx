import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { formatAgo } from "@/lib/time";
import { Button } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { PairingPanel } from "./PairingPanel";
import { AboutFields, PersonFields } from "./ProfileFields";
import { profileFromRecipient, profilePayload, validateProfile, type ProfileErrors } from "./profileForm";
import { SupportLevelPicker } from "./SupportLevelPicker";
import type { SupportLevel } from "./supportLevels";
import { recipientKey, useRecipient } from "./useRecipient";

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
        {recipient.data && <span className="block text-xl text-ink-muted">{recipient.data.display_name}</span>}
      </h1>
      {recipient.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : recipient.isError ? (
        <ErrorState message={t("family.settings.loadError")} actions={<Button onClick={() => void recipient.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <>
          <ProfileSection recipient={recipient.data} />
          <SupportSection recipient={recipient.data} />
          <DevicesSection rid={rid} />
          <CircleSection recipient={recipient.data} />
          {recipient.data.role === "owner" && <DangerSection recipient={recipient.data} />}
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function usePatch(rid: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const { data, error } = await api.PATCH("/api/recipients/{rid}", { params: { path: { rid } }, body: body as never });
      if (error || !data) throw new Error("patch");
      return data;
    },
    onSuccess: async (data) => {
      queryClient.setQueryData(recipientKey(rid), data);
      await queryClient.invalidateQueries({ queryKey: ["recipients"] });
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
  const patch = usePatch(recipient.id);
  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateProfile(form, "about");
    setErrors(found);
    if (Object.keys(found).length) return;
    patch.mutate(profilePayload(form));
  }
  return (
    <Section title={t("family.settings.profile")}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-8">
        <AboutFields form={form} onChange={setForm} errors={errors} />
        <PersonFields form={form} onChange={setForm} errors={errors} />
        {patch.isError && <ErrorState message={t("family.settings.saveError")} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={patch.isPending}>
            {t("family.settings.saveProfile")}
          </Button>
          <Saved show={patch.isSuccess && !patch.isPending} />
        </div>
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
      <SupportLevelPicker value={level} onChange={setLevel} showHint={false} />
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

/** Подтверждение на месте, без всплывающих окон: второе нажатие — осознанное. */
function ConfirmInline({ text, action, onConfirm, onCancel, busy }: { text: string; action: string; onConfirm: () => void; onCancel: () => void; busy: boolean }) {
  const { t } = useTranslation();
  return (
    <div role="alertdialog" aria-label={text} className="flex flex-col gap-3 rounded-md border-2 border-danger bg-danger-soft p-3">
      <p>{text}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" size="compact" onClick={onConfirm} disabled={busy}>
          {action}
        </Button>
        <Button variant="neutral" size="compact" onClick={onCancel}>
          {t("family.settings.cancel")}
        </Button>
      </div>
    </div>
  );
}

function DevicesSection({ rid }: { rid: string }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const devices = useQuery({
    queryKey: ["devices", rid],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/devices", { params: { path: { rid } } });
      if (error || !data) throw new Error("devices");
      return data;
    },
  });
  const revoke = useMutation({
    mutationFn: async (deviceId: string) => {
      const { error, response } = await api.DELETE("/api/recipients/{rid}/devices/{device_id}", {
        params: { path: { rid, device_id: deviceId } },
      });
      if (error && response.status !== 404) throw new Error("revoke");
    },
    onSuccess: async () => {
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["devices", rid] });
    },
  });
  return (
    <Section title={t("family.settings.devices")}>
      {devices.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : devices.isError ? (
        <ErrorState message={t("common.error")} actions={<Button onClick={() => void devices.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <>
          {devices.data.length === 0 ? (
            <p className="text-ink-muted">{t("family.settings.noDevices")}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {devices.data.map((d) => (
                <li key={d.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold">{d.label || t("family.settings.deviceUnnamed")}</p>
                    <p className="text-sm text-ink-muted">
                      {d.last_seen_at
                        ? t("family.settings.deviceSeen", { time: formatAgo(new Date(d.last_seen_at), i18n.language) })
                        : t("family.settings.deviceNeverSeen")}
                    </p>
                  </div>
                  {confirming === d.id ? (
                    <ConfirmInline
                      text={t("family.settings.disconnectConfirm")}
                      action={t("family.settings.disconnect")}
                      busy={revoke.isPending}
                      onConfirm={() => revoke.mutate(d.id)}
                      onCancel={() => setConfirming(null)}
                    />
                  ) : (
                    <Button variant="neutral" size="compact" onClick={() => setConfirming(d.id)}>
                      {t("family.settings.disconnect")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {revoke.isError && <ErrorState message={t("common.error")} />}
          <PairingPanel rid={rid} knownDevices={devices.data.length} />
        </>
      )}
    </Section>
  );
}

function CircleSection({ recipient }: { recipient: Recipient }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const rid = recipient.id;
  const isOwner = recipient.role === "owner";
  const [confirming, setConfirming] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const me = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/me");
      if (error || !data) throw new Error("me");
      return data;
    },
  });
  const members = useQuery({
    queryKey: ["members", rid],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/members", { params: { path: { rid } } });
      if (error || !data) throw new Error("members");
      return data;
    },
  });
  const invite = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/invites", { params: { path: { rid } } });
      if (error || !data) throw new Error("invite");
      return data;
    },
  });
  const remove = useMutation({
    mutationFn: async (userId: string) => {
      const { error, response } = await api.DELETE("/api/recipients/{rid}/members/{user_id}", {
        params: { path: { rid, user_id: userId } },
      });
      if (error && response.status !== 404) throw new Error("remove");
    },
    onSuccess: async () => {
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["members", rid] });
    },
  });
  const until = invite.data
    ? new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { day: "numeric", month: "long" }).format(new Date(invite.data.expires_at))
    : "";
  return (
    <Section title={t("family.settings.circle")}>
      {members.isPending ? (
        <LoadingState text={t("common.loading")} />
      ) : members.isError ? (
        <ErrorState message={t("common.error")} actions={<Button onClick={() => void members.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {members.data.map((m) => {
            const self = m.user_id === me.data?.id;
            return (
              <li key={m.user_id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-semibold">
                    {m.full_name ?? "—"}
                    {self && <span className="font-normal text-ink-muted"> · {t("family.settings.you")}</span>}
                  </p>
                  <p className="text-sm text-ink-muted">
                    {t(m.role === "owner" ? "family.settings.owner" : "family.settings.member")}
                    {m.relation ? ` · ${m.relation}` : ""}
                  </p>
                </div>
                {isOwner && !self && m.role !== "owner" &&
                  (confirming === m.user_id ? (
                    <ConfirmInline
                      text={t("family.settings.removeConfirm", { name: m.full_name ?? "" })}
                      action={t("family.settings.remove")}
                      busy={remove.isPending}
                      onConfirm={() => remove.mutate(m.user_id)}
                      onCancel={() => setConfirming(null)}
                    />
                  ) : (
                    <Button variant="neutral" size="compact" onClick={() => setConfirming(m.user_id)}>
                      {t("family.settings.remove")}
                    </Button>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {remove.isError && <ErrorState message={t("common.error")} />}
      {isOwner &&
        (invite.data ? (
          <div className="flex flex-col gap-3">
            <Field label={t("family.settings.inviteLink")} readOnly value={invite.data.url} onFocus={(e) => e.currentTarget.select()} hint={t("family.settings.inviteExpires", { time: until })} />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(invite.data.url).then(() => setCopied(true));
                }}
              >
                {t("family.settings.copy")}
              </Button>
              {copied && <p role="status" className="font-semibold text-primary">{t("family.settings.copied")}</p>}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            {invite.isError && <ErrorState message={t("common.error")} />}
            <Button variant="secondary" onClick={() => invite.mutate()} disabled={invite.isPending}>
              {t("family.settings.invite")}
            </Button>
          </div>
        ))}
    </Section>
  );
}

function DangerSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE("/api/recipients/{rid}", { params: { path: { rid: recipient.id } } });
      if (error) throw new Error("delete");
    },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: recipientKey(recipient.id) });
      await queryClient.invalidateQueries({ queryKey: ["recipients"] });
      navigate("/family", { replace: true });
    },
  });
  const matches = typed.trim() === recipient.display_name.trim();
  return (
    <section className="flex flex-col gap-4 rounded-md border-2 border-danger p-4 sm:p-6">
      <h2 className="text-xl font-semibold text-danger">{t("family.settings.danger")}</h2>
      <h3 className="font-semibold">{t("family.settings.deleteTitle")}</h3>
      <p>{t("family.settings.deleteText")}</p>
      <Field label={t("family.settings.deleteType", { name: recipient.display_name })} autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} className="max-w-sm" />
      {remove.isError && <ErrorState message={t("family.settings.deleteError")} />}
      <Button variant="danger" className="self-start" disabled={!matches || remove.isPending} onClick={() => remove.mutate()}>
        {t("family.settings.delete")}
      </Button>
    </section>
  );
}
