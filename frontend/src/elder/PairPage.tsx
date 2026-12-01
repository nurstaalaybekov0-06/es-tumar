import { useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { setLanguage } from "@/i18n";
import { deviceToken } from "@/lib/deviceToken";

import { ElderLayout } from "./ElderLayout";
import { BigButton } from "./ui/BigButton";

const LENGTH = 6;
const PAIR_CODE = /^\d{6}$/;

function initialDigits(code: string | null): string[] {
  if (code && PAIR_CODE.test(code)) return [...code];
  return Array<string>(LENGTH).fill("");
}

/** `/app/pair` (ТЗ 4.3): 6 больших полей, код из QR (`?code=`), затем настройка телефона. */
export function PairPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [digits, setDigits] = useState(() => initialDigits(params.get("code")));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const submitting = useRef(false);
  const code = digits.join("");
  const complete = PAIR_CODE.test(code);

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  function setAt(index: number, value: string) {
    const entered = value.replace(/\D/g, "").slice(0, LENGTH);
    if (value && !entered) return;
    const next = [...digits];
    const start = entered.length === LENGTH ? 0 : index;
    const end = Math.min(LENGTH, start + entered.length);
    if (!entered) next[index] = "";
    for (let i = start; i < end; i++) next[i] = entered[i - start] ?? "";
    setDigits(next);
    setError(null);
    if (entered) inputs.current[Math.min(end, LENGTH - 1)]?.focus();
  }

  function onKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      event.preventDefault();
      setAt(index - 1, "");
      inputs.current[index - 1]?.focus();
    }
  }

  function onPaste(index: number, event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    const pasted = event.clipboardData.getData("text");
    if (/\d/.test(pasted)) setAt(index, pasted);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!complete || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.POST("/api/device/pair", {
        body: { code }, cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      });
      if (!data?.device_token || !response.ok) {
        const status = response.status;
        setError(t(status === 429 ? "elder.pair.rateLimited" : status === 400 || status === 422 ? "elder.pair.invalid" : "elder.pair.network"));
        return;
      }
      await setLanguage(data.recipient.locale);
      await deviceToken.save(data.device_token);
      navigate("/app/setup", { replace: true });
    } catch {
      setError(t("elder.pair.network"));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <ElderLayout>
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
              onChange={(e) => {
                const input = e.nativeEvent;
                const typed = input instanceof InputEvent && input.inputType === "insertText" ? input.data : null;
                setAt(i, typed?.length === 1 ? typed : e.target.value);
              }}
              onKeyDown={(e) => onKeyDown(i, e)}
              onPaste={(e) => onPaste(i, e)}
              onFocus={(e) => e.currentTarget.select()}
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={i === 0 ? "one-time-code" : "off"}
              maxLength={i === 0 ? LENGTH : 1}
              readOnly={busy}
              aria-label={t("elder.pair.digit", { n: i + 1 })}
              aria-invalid={error === t("elder.pair.invalid") || undefined}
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
