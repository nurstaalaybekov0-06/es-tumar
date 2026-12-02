import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { Button } from "@/ui/Button";
import { buttonClass } from "@/ui/buttonClass";
import { ErrorState } from "@/ui/states";

import { useAuth } from "./auth/authContext";
import { meQuery } from "./queries";
import { useExpired } from "./recipient/useExpired";

const POLL_MS = 3000;

/** Telegram в `/family/account`: ссылка на бота на 15 минут, ожидание привязки, отключение (ТЗ 8.8.2). */
export function TelegramPanel({ linked }: { linked: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { sessionSignal } = useAuth();
  const titleId = useId();
  const link = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/telegram/link-token", { signal: sessionSignal });
      if (error || !data) throw new Error(error?.code ?? "link");
      return data;
    },
  });
  const unlink = useMutation({
    mutationFn: async () => {
      const { error } = await api.DELETE("/api/telegram/link", { signal: sessionSignal });
      if (error) throw new Error("unlink");
    },
    onSuccess: async () => {
      link.reset();
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    },
  });

  return (
    <section aria-labelledby={titleId} className="flex flex-col items-start gap-4 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 id={titleId} className="font-display text-xl font-semibold">
        {t("family.telegram.title")}
      </h2>
      {linked ? (
        <>
          <p role="status" className="font-semibold text-primary">{t("family.telegram.linked")}</p>
          <p className="text-ink-muted">{t("family.telegram.commands")}</p>
          {unlink.isError && <ErrorState message={t("family.telegram.unlinkError")} />}
          <Button variant="secondary" onClick={() => unlink.mutate()} disabled={unlink.isPending} aria-busy={unlink.isPending}>
            {t("family.telegram.unlink")}
          </Button>
        </>
      ) : link.data ? (
        <LinkAttempt key={link.submittedAt} link={link.data} onNewLink={() => link.mutate()} />
      ) : (
        <>
          <p>{t("family.telegram.lead")}</p>
          {link.isError && (
            <ErrorState message={t(link.error.message === "TELEGRAM_UNAVAILABLE" ? "family.telegram.unavailable" : "family.telegram.error")} />
          )}
          <Button onClick={() => link.mutate()} disabled={link.isPending} aria-busy={link.isPending}>
            {t(link.isPending ? "common.loading" : "family.telegram.connect")}
          </Button>
        </>
      )}
    </section>
  );
}

function LinkAttempt({ link, onNewLink }: { link: Schemas["LinkTokenOut"]; onNewLink: () => void }) {
  const { t, i18n } = useTranslation();
  const deadline = Date.parse(link.expires_at);
  const expired = useExpired(deadline);
  // Пока ссылка жива, проверяем привязку: бот отвечает в Telegram, кабинет узнаёт об этом из `/api/me`.
  const me = useQuery({ ...meQuery, refetchInterval: expired ? false : POLL_MS, refetchIntervalInBackground: true });
  const expires = new Intl.DateTimeFormat(i18n.language === "ky" ? ["ky-KG", "ru-RU"] : "ru-RU", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(deadline);

  if (expired) {
    return (
      <>
        <p role="status">{t("family.telegram.expired")}</p>
        <Button onClick={onNewLink}>{t("family.telegram.new")}</Button>
      </>
    );
  }
  return (
    <>
      <ol className="list-decimal space-y-2 pl-5">
        <li>{t("family.telegram.steps.one")}</li>
        <li>{t("family.telegram.steps.two")}</li>
      </ol>
      <a href={link.deep_link} target="_blank" rel="noopener noreferrer" className={buttonClass({})}>
        {t("family.telegram.open")}
      </a>
      <p className="text-sm text-ink-muted">{t("family.telegram.expires", { time: expires })}</p>
      <p role="status" className="text-ink-muted">
        {me.isError ? t("family.telegram.pollError") : t("family.telegram.waiting")}
      </p>
    </>
  );
}
