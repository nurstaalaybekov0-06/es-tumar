import { useState } from "react";
import { useTranslation } from "react-i18next";

import { checkinCardVisible, readTappedOn, rememberTap } from "@/features/checks/checkin";
import type { Language } from "@/i18n";
import { outbox } from "@/lib/outbox";
import { playPhrase } from "@/lib/voice";
import { cn } from "@/ui/cn";

import { BigButton } from "../ui/BigButton";
import { localIsoDate } from "./time";

type Props = {
  recipientId: string;
  now: Date;
  zone: string;
  enabled: boolean;
  deadline: string;
  checkedInToday: boolean;
  profileAt?: Date;
  simple: boolean;
};

/**
 * Утренняя отметка (ТЗ 5.2, 8.19): с 05:00 до срока — «Доброе утро! Всё хорошо?» и «Я в порядке».
 * Нажатие уходит через outbox: без сети отметка дойдёт позже со временем нажатия.
 */
export function CheckinCard({ recipientId, now, zone, enabled, deadline, checkedInToday, profileAt, simple }: Props) {
  const { t, i18n } = useTranslation();
  const lang: Language = i18n.language === "ky" ? "ky" : "ru";
  const today = localIsoDate(now, zone);
  const [tappedOn, setTappedOn] = useState(() => readTappedOn(recipientId));
  const [thanked, setThanked] = useState<string | null>(null);

  if (thanked === today) {
    return (
      <p role="status" className="rounded-lg border-2 border-primary bg-primary-soft p-4 text-elder-lg font-semibold text-primary">
        {t("checkin.thanks")}
      </p>
    );
  }
  if (!checkinCardVisible({ now, zone, enabled, deadline, checkedInToday, profileAt, tappedOn })) return null;

  function confirm() {
    rememberTap(recipientId, today);
    setTappedOn(today);
    setThanked(today);
    void outbox().post({ kind: "checkin", body: { client_ts: new Date().toISOString() } }).catch(() => undefined);
  }

  const title = t("checkin.title");
  return (
    <section aria-labelledby="checkin-title" className="flex flex-col gap-4 rounded-lg border-4 border-primary bg-paper p-4">
      <h2 id="checkin-title" className={cn("font-semibold", simple ? "text-elder-h" : "text-elder-lg")}>{title}</h2>
      <BigButton size="large" onClick={confirm}>
        <span aria-hidden="true">✓</span> {t("checkin.ok")}
      </BigButton>
      <BigButton variant="neutral" onClick={() => void playPhrase("checkin", title, lang, { preferSpeech: true })}>
        <span aria-hidden="true">🔊</span> {t("messages.listen")}
      </BigButton>
    </section>
  );
}
