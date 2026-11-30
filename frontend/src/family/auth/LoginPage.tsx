import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useSearchParams } from "react-router";

import { safeReturnTo } from "@/lib/returnTo";
import { getSupabase } from "@/lib/supabase";
import { Button, ButtonLink } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState, LoadingState } from "@/ui/states";

import { authErrorKey, EMAIL_PATTERN, focusInvalidField } from "./authErrors";
import { AuthLayout } from "./AuthLayout";
import { useAuth } from "./authContext";

/** `/auth/login`: почта и пароль; после входа — туда, откуда пришли (`?next=`). */
export function LoginPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const next = safeReturnTo(params.get("next"));
  const { configured, loading, session } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to={next} replace />;
  const query = params.get("next") ? `?next=${encodeURIComponent(next)}` : "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = {
      email: !email.trim() ? t("auth.errors.required") : !EMAIL_PATTERN.test(email.trim()) ? t("auth.errors.emailInvalid") : undefined,
      password: password ? undefined : t("auth.errors.required"),
    };
    setFieldError(errors);
    if (errors.email || errors.password) {
      focusInvalidField(event.currentTarget);
      return;
    }
    const supabase = getSupabase();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (authError) setError(t(authErrorKey(authError)));
    } catch {
      setError(t("auth.errors.network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("auth.loginTitle")} lead={t("auth.loginLead")}>
      {!configured ? (
        <ErrorState message={t("auth.notConfigured")} actions={<ButtonLink to="/test">{t("landing.cta.test")}</ButtonLink>} />
      ) : loading ? <LoadingState nested text={t("common.loading")} /> : (
        <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
          <Field
            label={t("auth.email")}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={fieldError.email}
          />
          <Field
            label={t("auth.password")}
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldError.password}
          />
          {error && <ErrorState message={error} />}
          <Button type="submit" size="lg" block disabled={busy} aria-busy={busy}>
            {t(busy ? "common.loading" : "auth.login")}
          </Button>
          <div className="flex flex-col gap-1">
            <Link to={`/auth/reset${query}`} className="flex min-h-control-small w-fit items-center rounded-sm text-lake underline underline-offset-4 hover:text-ink">
              {t("auth.forgot")}
            </Link>
            <p>
              {t("auth.noAccount")}{" "}
              <Link to={`/auth/register${query}`} className="rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
                {t("auth.toRegister")}
              </Link>
            </p>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
