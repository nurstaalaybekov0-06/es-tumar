import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";

import { loginPath, safeReturnTo } from "@/lib/returnTo";
import { getSupabase } from "@/lib/supabase";
import { Button, ButtonLink } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { ErrorState } from "@/ui/states";

import { authErrorKey, EMAIL_PATTERN, MIN_PASSWORD_LENGTH } from "./authErrors";
import { AuthLayout } from "./AuthLayout";
import { useAuth } from "./authContext";

type Errors = Partial<Record<"fullName" | "email" | "password", string>>;

/** `/auth/register`: имя, телефон (необязательно), почта, пароль. Профиль создаёт API при первом входе. */
export function RegisterPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const next = safeReturnTo(params.get("next"));
  const navigate = useNavigate();
  const { configured, session } = useAuth();
  const [form, setForm] = useState({ fullName: "", phone: "", email: "", password: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to={next} replace />;
  const query = params.get("next") ? `?next=${encodeURIComponent(next)}` : "";
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const email = form.email.trim();
    const found: Errors = {
      fullName: form.fullName.trim() ? undefined : t("auth.errors.required"),
      email: !email ? t("auth.errors.required") : !EMAIL_PATTERN.test(email) ? t("auth.errors.emailInvalid") : undefined,
      password: form.password.length < MIN_PASSWORD_LENGTH ? t("auth.errors.weakPassword") : undefined,
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    const supabase = getSupabase();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    try {
      const { data, error: authError } = await supabase.auth.signUp({
        email,
        password: form.password,
        options: {
          data: { full_name: form.fullName.trim(), phone: form.phone.trim() || null },
          emailRedirectTo: `${window.location.origin}${loginPath(next)}`,
        },
      });
      if (authError) {
        setError(t(authErrorKey(authError)));
        return;
      }
      if (data.session) navigate(next, { replace: true });
      else setSentTo(email); // включено подтверждение почты
    } catch {
      setError(t("auth.errors.network"));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title={t("auth.checkEmailTitle")} lead={t("auth.checkEmail", { email: sentTo })}>
        <ButtonLink to={`/auth/login${query}`} variant="secondary">
          {t("auth.backToLogin")}
        </ButtonLink>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={t("auth.registerTitle")} lead={t("auth.registerLead")}>
      {!configured ? (
        <ErrorState message={t("auth.notConfigured")} actions={<ButtonLink to="/test">{t("landing.cta.test")}</ButtonLink>} />
      ) : (
        <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
          <Field label={t("auth.fullName")} name="name" autoComplete="name" maxLength={120} value={form.fullName} onChange={set("fullName")} error={errors.fullName} />
          <Field label={t("auth.phone")} hint={t("auth.phoneHint")} type="tel" name="phone" autoComplete="tel" inputMode="tel" maxLength={32} value={form.phone} onChange={set("phone")} />
          <Field label={t("auth.email")} type="email" name="email" autoComplete="email" inputMode="email" value={form.email} onChange={set("email")} error={errors.email} />
          <Field label={t("auth.password")} hint={t("auth.passwordHint")} type="password" name="new-password" autoComplete="new-password" value={form.password} onChange={set("password")} error={errors.password} />
          {error && <ErrorState message={error} />}
          <Button type="submit" size="lg" block disabled={busy}>
            {t("auth.register")}
          </Button>
          <p>
            {t("auth.haveAccount")}{" "}
            <Link to={`/auth/login${query}`} className="rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
              {t("auth.toLogin")}
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}
