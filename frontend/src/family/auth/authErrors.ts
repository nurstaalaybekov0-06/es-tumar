import type { AuthError } from "@supabase/supabase-js";

/** Ошибка Supabase Auth → ключ понятного текста (без технических подробностей). */
export function authErrorKey(error: Pick<AuthError, "code" | "status" | "message"> | null | undefined): string {
  if (!error) return "auth.errors.network";
  const code = error.code ?? "";
  if (code === "invalid_credentials") return "auth.errors.invalid";
  if (code === "email_not_confirmed") return "auth.errors.notConfirmed";
  if (code === "user_already_exists" || code === "email_exists") return "auth.errors.exists";
  if (code === "weak_password") return "auth.errors.weakPassword";
  if (code === "over_request_rate_limit" || code === "over_email_send_rate_limit" || error.status === 429) {
    return "auth.errors.rateLimited";
  }
  if (code === "email_address_invalid" || code === "validation_failed") return "auth.errors.emailInvalid";
  if (error.status === 400) return "auth.errors.invalid";
  return "auth.errors.network";
}

export const MIN_PASSWORD_LENGTH = 8;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_PATTERN = /^(?:[+() -]*[0-9][0-9+() -]*)?$/;

export function focusInvalidField(form: HTMLFormElement): void {
  requestAnimationFrame(() => form.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus());
}
