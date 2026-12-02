import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { LanguageSwitch } from "@/app/LanguageSwitch";
import { telHref } from "@/features/safety/contacts";
import { locateOnce, type Fix } from "@/features/safety/heartbeat";
import { buttonClass } from "@/ui/buttonClass";
import { Button } from "@/ui/Button";
import { Field } from "@/ui/Field";
import { LogoMark } from "@/ui/Logo";
import { ErrorState, LoadingState } from "@/ui/states";

import { EMERGENCY_PHONE, loadFound, notifyBody, notifyFamily, type FoundData, type NotifyResult } from "./foundApi";

const MESSAGE_MAX = 300; // как в API
const PHONE_MAX = 32;
const TIPS = ["calm", "noArgue", "water", "stay"] as const;

type Locate = () => Promise<Fix | null>;
const browserLocate: Locate = () => locateOnce(typeof navigator === "undefined" ? undefined : navigator.geolocation);

/** Поисковики не индексируют страницу: в ссылке — токен карточки (ТЗ 8.17.2). */
function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.append(meta);
    return () => meta.remove();
  }, []);
}

function FoundLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col bg-paper text-lg text-ink">
      <header className="mx-auto flex w-full max-w-xl items-center justify-between gap-4 px-4 py-3">
        <span className="flex items-center gap-2 font-display text-xl font-semibold">
          <LogoMark className="size-9" />
          {t("common.appName")}
        </span>
        <LanguageSwitch />
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-4 pb-8">{children}</main>
      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 py-5">
          <p className="font-semibold">{t("found.emergency")}</p>
          <a href={telHref(EMERGENCY_PHONE)} className={buttonClass({ variant: "danger", size: "lg", block: true })}>
            {t("found.call103", { phone: EMERGENCY_PHONE })}
          </a>
        </div>
      </footer>
    </div>
  );
}

/** `/found/:token` — страница для человека, который отсканировал QR на карточке (ТЗ 8.17.2). */
export function FoundPage({ locate = browserLocate }: { locate?: Locate }) {
  const { t } = useTranslation();
  const { token = "" } = useParams();
  useNoIndex();
  // Один запрос на открытие: каждое открытие записывается в историю сканирований.
  const found = useQuery({
    queryKey: ["found", token],
    queryFn: ({ signal }) => loadFound(token, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (found.isPending) {
    return <FoundLayout><LoadingState text={t("common.loading")} nested /></FoundLayout>;
  }
  const result = found.data;
  if (!result || result.status === "error") {
    return (
      <FoundLayout>
        <ErrorState message={t("found.loadError")} actions={<Button onClick={() => void found.refetch()}>{t("common.retry")}</Button>} />
      </FoundLayout>
    );
  }
  if (result.status === "invalid") return <InvalidCard />;
  return <FoundCard token={token} data={result.data} locate={locate} />;
}

function InvalidCard() {
  const { t } = useTranslation();
  return (
    <FoundLayout>
      <h1 className="font-display text-3xl font-semibold">{t("found.invalidTitle")}</h1>
      <p className="text-xl">{t("found.invalidText", { phone: EMERGENCY_PHONE })}</p>
    </FoundLayout>
  );
}

function FoundCard({ token, data, locate }: { token: string; data: FoundData; locate: Locate }) {
  const { t } = useTranslation();
  const context = data.grammatical_gender === "f" ? "female" : data.grammatical_gender === "m" ? "male" : undefined;
  return (
    <FoundLayout>
      <h1 className="font-display text-3xl font-semibold">{t("found.thanks")}</h1>
      <p className="text-xl wrap-anywhere">{t("found.stayCalm", { name: data.shown_name, context })}</p>
      {data.show_memory_line && <p className="rounded-md bg-lake-soft px-4 py-3">{t("found.memory")}</p>}
      {data.address && (
        <section aria-labelledby="found-address" className="flex flex-col gap-1">
          <h2 id="found-address" className="font-semibold">{t("found.addressTitle")}</h2>
          <p className="text-xl wrap-anywhere">{data.address}</p>
        </section>
      )}

      {data.phones.length > 0 && (
        <section aria-labelledby="found-call" className="flex flex-col gap-3">
          <h2 id="found-call" className="text-xl font-semibold">{t("found.callTitle")}</h2>
          {data.phones.map((phone) => (
            <a
              key={`${phone.name}-${phone.phone}`}
              href={telHref(phone.phone)}
              className={buttonClass({ size: "lg", block: true, className: "flex-col gap-0 py-3" })}
            >
              <span className="wrap-anywhere">
                {t("found.callName", { name: phone.name, relation: t(`family.relatives.relations.${phone.relation}`) })}
              </span>
              <span className="font-normal tabular-nums">{phone.phone}</span>
            </a>
          ))}
        </section>
      )}

      <NotifyForm token={token} locate={locate} />

      <section aria-labelledby="found-tips" className="flex flex-col gap-2">
        <h2 id="found-tips" className="text-xl font-semibold">{t("found.tipsTitle")}</h2>
        <ul className="flex list-disc flex-col gap-1 pl-6">
          {TIPS.map((tip) => <li key={tip}>{t(`found.tips.${tip}`)}</li>)}
        </ul>
      </section>
    </FoundLayout>
  );
}

function NotifyForm({ token, locate }: { token: string; locate: Locate }) {
  const { t } = useTranslation();
  const messageId = useId();
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NotifyResult | null>(null);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current) return; // второе нажатие не шлёт второе сообщение
    sending.current = true;
    setBusy(true);
    setResult(null);
    const fix = await locate();
    const outcome = await notifyFamily(token, notifyBody(fix, phone, message));
    sending.current = false;
    if (!mounted.current) return;
    setBusy(false);
    setResult(outcome);
  }

  if (result === "sent" || result === "sentNoPoint") {
    return (
      <p role="status" className="rounded-md bg-primary-soft px-4 py-4 text-xl font-semibold text-primary">
        {t(result === "sent" ? "found.sent" : "found.sentNoPoint")}
      </p>
    );
  }
  if (result === "invalid") {
    return <p role="alert" className="rounded-md bg-apricot-soft px-4 py-3 font-semibold">{t("found.invalidTitle")}</p>;
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4 rounded-lg border-2 border-primary p-4" noValidate>
      <p>{t("found.notifyHint")}</p>
      <Field
        label={t("found.finderPhone")}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        maxLength={PHONE_MAX}
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
        error={result === "badPhone" ? t("found.phoneInvalid") : null}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={messageId} className="font-semibold">{t("found.message")}</label>
        <textarea
          id={messageId}
          rows={3}
          maxLength={MESSAGE_MAX}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          className="w-full rounded-md border-2 border-control-line bg-paper px-3 py-2 text-base text-ink hover:border-ink"
        />
      </div>
      {(result === "failed" || result === "limited") && (
        <p role="alert" className="rounded-md bg-apricot-soft px-3 py-2 font-semibold">
          {t(result === "failed" ? "found.failed" : "found.limited")}
        </p>
      )}
      <Button type="submit" size="lg" block disabled={busy} className="text-xl">
        {busy ? t("found.locating") : t("found.notify")}
      </Button>
    </form>
  );
}
