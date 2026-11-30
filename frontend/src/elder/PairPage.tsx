import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { setLanguage } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";

import { ElderLayout } from "./ElderLayout";
import { BigButton } from "./ui/BigButton";

const LENGTH = 6;

function digitsFrom(value: string | null): string[] {
  const digits = (value ?? "").replace(/\D/g, "").slice(0, LENGTH).split("");
  return Array.from({ length: LENGTH }, (_, i) => digits[i] ?? "");
}

/** `/app/pair` (ТЗ 4.3): 6 больших полей, код из QR (`?code=`), затем настройка телефона. */
export function PairPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [digits, setDigits] = useState(() => digitsFrom(params.get("code")));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const code = digits.join("");
  const complete = /^\d{6}$/.test(code);

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  function setAt(index: number, value: string) {
    const digit = value.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[index] = digit;
    setDigits(next);
    setError(null);
    if (digit && index < LENGTH - 1) inputs.current[index + 1]?.focus();
  }

  function onKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) inputs.current[index - 1]?.focus();
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (pasted.replace(/\D/g, "").length < 2) return;
    event.preventDefault();
    const next = digitsFrom(pasted);
    setDigits(next);
    inputs.current[Math.min(next.filter(Boolean).length, LENGTH - 1)]?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!complete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.POST("/api/device/pair", { body: { code } });
      if (!data) {
        setError(t(response.status === 429 ? "elder.pair.rateLimited" : response.status >= 500 ? "elder.pair.network" : "elder.pair.invalid"));
        return;
      }
      await deviceToken.save(data.device_token);
      queryClient.removeQueries({ queryKey: ["device"] });
      await setLanguage(data.recipient.locale);
      navigate("/app/setup", { replace: true });
    } catch {
      setError(t("elder.pair.network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ElderLayout home>
      <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">
        {t("elder.pair.title")}
      </h1>
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-6">
        <p id="pair-lead">{t("elder.pair.lead")}</p>
        <div className="grid grid-cols-6 gap-2" role="group" aria-describedby="pair-lead">
          {digits.map((digit, i) => (
            <input
              key={i}
              ref={(el) => {
                inputs.current[i] = el;
              }}
              value={digit}
              onChange={(e) => setAt(i, e.target.value)}
              onKeyDown={(e) => onKeyDown(i, e)}
              onPaste={onPaste}
              onFocus={(e) => e.currentTarget.select()}
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={1}
              aria-label={t("elder.pair.digit", { n: i + 1 })}
              aria-invalid={error ? true : undefined}
              className="min-h-control-lg w-full rounded-md border-2 border-ink bg-paper text-center text-elder-xl font-semibold"
            />
          ))}
        </div>
        {error && (
          <p role="alert" className="rounded-md border-2 border-apricot bg-apricot-soft p-4">
            {error}
          </p>
        )}
        <BigButton type="submit" disabled={!complete || busy}>
          {busy ? t("elder.pair.connecting") : t("elder.pair.connect")}
        </BigButton>
        <p className="text-ink-muted">{t("elder.pair.homeHint")}</p>
      </form>
    </ElderLayout>
  );
}
