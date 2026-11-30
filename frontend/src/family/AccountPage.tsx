import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { setLanguage } from "@/i18n";
import { Button } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { useAuth } from "./auth/authContext";
import { focusInvalidField, PHONE_PATTERN } from "./auth/authErrors";
import { meQuery } from "./queries";

type Me = Schemas["MeOut"];

/** `/family/account`: имя, телефон, язык (кабинета и сообщений Telegram), выход. */
export function AccountPage() {
  const { t } = useTranslation();
  const { signOut } = useAuth();
  const query = useQuery(meQuery);
  return (
    <section aria-labelledby="account-title" className="max-w-xl">
      <h1 id="account-title" className="font-display text-2xl font-semibold sm:text-3xl">
        {t("family.account.title")}
      </h1>
      <p className="mt-2 text-ink-muted">{t("family.account.lead")}</p>
      <div className="mt-6">
        {query.isPending ? (
          <LoadingState nested text={t("common.loading")} />
        ) : query.isError ? (
          <ErrorState message={t("family.account.loadError")} actions={<Button onClick={() => void query.refetch()}>{t("common.retry")}</Button>} />
        ) : (
          <AccountForm me={query.data} />
        )}
      </div>
      <Button className="mt-8" variant="secondary" onClick={() => void signOut()}>
        {t("family.account.signOut")}
      </Button>
    </section>
  );
}

function AccountForm({ me }: { me: Me }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { sessionSignal } = useAuth();
  const [form, setForm] = useState({ full_name: me.full_name, phone: me.phone ?? "", locale: me.locale });
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PATCH("/api/me", {
        body: { full_name: form.full_name.trim(), phone: form.phone.trim() || null, locale: form.locale },
        signal: sessionSignal,
      });
      if (error || !data) throw new Error("save");
      return data;
    },
    onSuccess: async (data) => {
      if (sessionSignal?.aborted) return;
      queryClient.setQueryData(meQuery.queryKey, data);
      await setLanguage(data.locale);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = form.full_name.trim() ? undefined : t("auth.errors.required");
    const phone = PHONE_PATTERN.test(form.phone.trim()) ? undefined : t("auth.errors.phoneInvalid");
    setErrors({ name, phone });
    if (name || phone) {
      focusInvalidField(event.currentTarget);
      return;
    }
    save.mutate();
  }

  return (
    <div className="flex flex-col gap-8">
      <form noValidate onSubmit={submit} className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
        <p className="wrap-anywhere">
          <span className="text-ink-muted">{t("auth.email")}: </span>
          {me.email}
        </p>
        <Field label={t("auth.fullName")} name="name" autoComplete="name" required maxLength={120} value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} error={errors.name} />
        <Field label={t("auth.phone")} hint={t("auth.phoneHint")} type="tel" name="phone" autoComplete="tel" inputMode="tel" maxLength={32} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} error={errors.phone} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 font-semibold">{t("family.account.language")}</legend>
          <div className="flex flex-wrap gap-2">
            {(["ru", "ky"] as const).map((lang) => (
              <Button key={lang} variant="neutral" aria-pressed={form.locale === lang} lang={lang} onClick={() => setForm({ ...form, locale: lang })}>
                {t(`common.language.${lang}`)}
              </Button>
            ))}
          </div>
        </fieldset>
        {save.isError && <ErrorState message={t("family.account.saveError")} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={save.isPending} aria-busy={save.isPending}>
            {t(save.isPending ? "common.loading" : "family.account.save")}
          </Button>
          {save.isSuccess && !save.isPending && (
            <p role="status" className="font-semibold text-primary">
              {t("family.account.saved")}
            </p>
          )}
        </div>
      </form>
      <p className="text-ink-muted">{t(me.telegram_linked ? "family.account.telegramLinked" : "family.account.telegramNotLinked")}</p>
    </div>
  );
}
