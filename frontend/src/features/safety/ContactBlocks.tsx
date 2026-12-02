/** Звонок родным и «Мой адрес» — общие блоки для «Помощь» и «Мой дом» (ТЗ 5.2, 8.9.1). */
import { useTranslation } from "react-i18next";

import type { Schemas } from "@/api/client";
import { BigAnchor } from "@/elder/ui/BigButton";

import { emergencyContacts, telHref, wayHomeUrl, type DeviceRelative } from "./contacts";
import type { SosPhase } from "./sos";

type Me = Schemas["DeviceMe"];

/** Что стало с сообщением родным: отправляем, получили, нет сети, не удалось. */
export function AlarmStatus({ phase }: { phase: SosPhase }) {
  const { t } = useTranslation();
  switch (phase) {
    case "sending":
      return <p role="status" className="text-elder-h font-semibold">{t("safety.sending")}</p>;
    case "sent":
      return <p role="status" className="text-elder-h font-semibold">{t("safety.sent")}</p>;
    case "offline":
      return (
        <div role="alert" className="flex flex-col gap-2 rounded-lg bg-apricot-soft p-4">
          <p className="text-elder-h font-semibold">{t("safety.offline")}</p>
          <p className="text-elder-lg">{t("safety.offlineRetry")}</p>
        </div>
      );
    case "failed":
      return <p role="alert" className="rounded-lg bg-apricot-soft p-4 text-elder-h font-semibold">{t("safety.failed")}</p>;
  }
}

export function CallButtons({ relatives }: { relatives: DeviceRelative[] }) {
  const { t } = useTranslation();
  if (relatives.length === 0) return <p className="text-elder-lg">{t("safety.noRelatives")}</p>;
  return (
    <ul className="flex flex-col gap-4">
      {relatives.map((relative) => (
        <li key={relative.id}>
          <BigAnchor href={telHref(relative.phone ?? "")} className="flex-col gap-0">
            <span className="wrap-anywhere">{t("safety.callName", { name: relative.name })}</span>
            <span className="text-elder font-normal tabular-nums">{relative.phone}</span>
          </BigAnchor>
        </li>
      ))}
    </ul>
  );
}

/** Карточка «Мой адрес»: адрес крупно, телефон родных, дорога домой, подсказка для прохожего. */
export function HomeCard({ me, page = false }: { me: Me; page?: boolean }) {
  const { t } = useTranslation();
  const [contact] = emergencyContacts(me.relatives);
  const Heading = page ? "h1" : "h2";
  return (
    <section aria-labelledby="home-card-title" className="flex flex-col gap-4 rounded-lg border-2 border-ink p-4">
      <Heading id="home-card-title" className="text-elder-h font-semibold">{t("safety.myAddress")}</Heading>
      <p className="text-elder-lg wrap-anywhere">{t("safety.showToPasserby")}</p>
      <p className="text-elder-h font-semibold wrap-anywhere">{me.home_address || t("safety.noAddress")}</p>
      {contact?.phone && (
        <p className="flex flex-col text-elder-lg">
          <span>{t("safety.familyPhone", { name: contact.name })}</span>
          <a href={telHref(contact.phone)} className="font-semibold tabular-nums underline underline-offset-4">
            {contact.phone}
          </a>
        </p>
      )}
      {me.home_lat !== null && me.home_lng !== null && (
        <BigAnchor href={wayHomeUrl(me.home_lat, me.home_lng)} target="_blank" rel="noopener noreferrer" variant="neutral">
          {t("safety.wayHome")}
        </BigAnchor>
      )}
    </section>
  );
}
