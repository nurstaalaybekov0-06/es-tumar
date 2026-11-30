import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";

import { getSupabase } from "@/lib/supabase";
import { Button, ButtonLink } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { authErrorKey, EMAIL_PATTERN, MIN_PASSWORD_LENGTH } from "./authErrors";
import { AuthLayout } from "./AuthLayout";
import { useAuth } from "./authContext";

/**
 * `/auth/reset`: запросить ссылку на почту; по ссылке из письма (`?mode=update`, Supabase сам создаёт
 * сессию восстановления) — задать новый пароль.
 */
export function ResetPage() {
  const [params] = useSearchParams();
  return params.get("mode") === "update" ? <UpdatePassword /> : <RequestLink />;
}

function RequestLink() {
  const { t } = useTranslation();
  const { configured } = useAuth();
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = email.trim();
    const invalid = !value ? t("auth.errors.required") : !EMAIL_PATTERN.test(value) ? t("auth.errors.emailInvalid") : undefined;
    setFieldError(invalid);
    const supabase = getSupabase();
    if (invalid || !supabase) return;
    setBusy(true);
    setError(null);
    try {
      const { error: authError } = await supabase.auth.resetPasswordForEmail(value, {
        redirectTo: `${window.location.origin}/auth/reset?mode=update`,
      });
      // Не раскрываем, есть ли такой адрес: при любом исходе, кроме сбоя сети и лимита, — одинаковый ответ.
      const key = authError ? authErrorKey(authError) : null;
      if (key === "auth.errors.network" || key === "auth.errors.rateLimited") setError(t(key));
      else setSent(true);
    } catch {
      setError(t("auth.errors.network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("auth.resetTitle")} lead={sent ? t("auth.resetSent") : t("auth.resetLead")}>
      {!configured ? (
        <ErrorState message={t("auth.notConfigured")} />
      ) : sent ? (
        <ButtonLink to="/auth/login" variant="secondary">
          {t("auth.backToLogin")}
        </ButtonLink>
      ) : (
        <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
          <Field label={t("auth.email")} type="email" name="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fieldError} />
          {error && <ErrorState message={error} />}
          <Button type="submit" size="lg" block disabled={busy}>
            {t("auth.resetSend")}
          </Button>
          <ButtonLink to="/auth/login" variant="quiet" className="-mx-2 w-fit">
            {t("auth.backToLogin")}
          </ButtonLink>
        </form>
      )}
    </AuthLayout>
  );
}

function UpdatePassword() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { loading, session } = useAuth();
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return <AuthLayout title={t("auth.resetTitle")}><LoadingState text={t("common.loading")} /></AuthLayout>;
  if (!session) {
    return (
      <AuthLayout title={t("auth.resetTitle")}>
        <ErrorState message={t("auth.resetExpired")} actions={<ButtonLink to="/auth/reset">{t("auth.requestNewLink")}</ButtonLink>} />
      </AuthLayout>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setFieldError(t("auth.errors.weakPassword"));
      return;
    }
    setFieldError(undefined);
    const supabase = getSupabase();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      const { error: authError } = await supabase.auth.updateUser({ password });
      if (authError) setError(t(authErrorKey(authError)));
      else navigate("/family", { replace: true });
    } catch {
      setError(t("auth.errors.network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("auth.resetTitle")}>
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
        <Field label={t("auth.newPassword")} hint={t("auth.passwordHint")} type="password" name="new-password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError} />
        {error && <ErrorState message={error} />}
        <Button type="submit" size="lg" block disabled={busy}>
          {t("auth.savePassword")}
        </Button>
      </form>
    </AuthLayout>
  );
}
