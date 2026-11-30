import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";

import { loginPath, safeReturnTo } from "@/lib/returnTo";
import { getSupabase } from "@/lib/supabase";
import { Button, ButtonLink } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { authErrorKey, EMAIL_PATTERN, focusInvalidField, MIN_PASSWORD_LENGTH } from "./authErrors";
import { AuthLayout } from "./AuthLayout";
import { useAuth } from "./authContext";

/**
 * `/auth/reset`: запросить ссылку на почту; по ссылке из письма (`?mode=update`, Supabase сам создаёт
 * сессию восстановления) — задать новый пароль.
 */
export function ResetPage() {
  const [params] = useSearchParams();
  const next = safeReturnTo(params.get("next"), "");
  return params.get("mode") === "update" ? <UpdatePassword next={next} /> : <RequestLink next={next} />;
}

function RequestLink({ next }: { next: string }) {
  const { t } = useTranslation();
  const { configured } = useAuth();
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = email.trim();
    const invalid = !value ? t("auth.errors.required") : !EMAIL_PATTERN.test(value) ? t("auth.errors.emailInvalid") : undefined;
    setFieldError(invalid);
    const supabase = getSupabase();
    if (invalid) {
      focusInvalidField(event.currentTarget);
      return;
    }
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      const redirect = new URL("/auth/reset?mode=update", window.location.origin);
      if (next) redirect.searchParams.set("next", next);
      const { error: authError } = await supabase.auth.resetPasswordForEmail(value, { redirectTo: redirect.href });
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
        <ButtonLink to={loginPath(next)}>
          {t("auth.backToLogin")}
        </ButtonLink>
      ) : (
        <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
          <Field label={t("auth.email")} type="email" name="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} error={fieldError} />
          {error && <ErrorState message={error} />}
          <Button type="submit" size="lg" block disabled={busy} aria-busy={busy}>
            {t(busy ? "common.loading" : "auth.resetSend")}
          </Button>
          <ButtonLink to={loginPath(next)} variant="quiet" className="-mx-2 w-fit">
            {t("auth.backToLogin")}
          </ButtonLink>
        </form>
      )}
    </AuthLayout>
  );
}

function UpdatePassword({ next }: { next: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { configured, loading, recovering, sessionSignal, finishRecovery } = useAuth();
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!configured) return <AuthLayout title={t("auth.resetTitle")}><ErrorState message={t("auth.notConfigured")} /></AuthLayout>;
  if (loading) return <AuthLayout title={t("auth.resetTitle")}><LoadingState nested text={t("common.loading")} /></AuthLayout>;
  if (!recovering) {
    const requestLink = next ? `/auth/reset?next=${encodeURIComponent(next)}` : "/auth/reset";
    return (
      <AuthLayout title={t("auth.resetTitle")}>
        <ErrorState message={t("auth.resetExpired")} actions={<ButtonLink to={requestLink}>{t("auth.requestNewLink")}</ButtonLink>} />
      </AuthLayout>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setFieldError(t("auth.errors.weakPassword"));
      focusInvalidField(event.currentTarget);
      return;
    }
    setFieldError(undefined);
    const supabase = getSupabase();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      const { error: authError } = await supabase.auth.updateUser({ password });
      if (sessionSignal?.aborted) return;
      if (!authError) {
        finishRecovery();
        void navigate(safeReturnTo(next), { replace: true });
      } else if (authError.status === 401 || authError.code === "session_not_found" || authError.code === "otp_expired") {
        finishRecovery();
      } else setError(t(authErrorKey(authError)));
    } catch {
      setError(t("auth.errors.network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("auth.resetTitle")}>
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
        <Field label={t("auth.newPassword")} hint={t("auth.passwordHint")} type="password" name="new-password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError} />
        {error && <ErrorState message={error} />}
        <Button type="submit" size="lg" block disabled={busy} aria-busy={busy}>
          {t(busy ? "common.loading" : "auth.savePassword")}
        </Button>
      </form>
    </AuthLayout>
  );
}
