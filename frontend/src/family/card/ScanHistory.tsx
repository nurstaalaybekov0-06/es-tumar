import { useTranslation } from "react-i18next";

import { telHref } from "@/features/safety/contacts";
import { EmptyState } from "@/ui/states";

import { mapUrl, type IdCardScan } from "./api";

/** История сканирований (ТЗ 8.17.2): открытия страницы и «Сообщить родным»; телефон нашедшего — 30 дней. */
export function ScanHistory({ scans, currentId }: { scans: IdCardScan[]; currentId: string | null }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { dateStyle: "medium", timeStyle: "short" });
  return (
    <section aria-labelledby="card-history" className="flex flex-col gap-3">
      <h2 id="card-history" className="text-xl font-semibold">{t("family.card.history")}</h2>
      {scans.length === 0 ? (
        <EmptyState text={t("family.card.historyEmpty")} />
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {scans.map((scan) => (
            <li key={scan.id} className="flex flex-col gap-1 py-3">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-semibold">{t(scan.kind === "notify" ? "family.card.scanNotify" : "family.card.scanView")}</span>
                <time dateTime={scan.created_at} className="text-ink-muted">{format.format(new Date(scan.created_at))}</time>
                {scan.card_id !== currentId && <span className="text-sm text-ink-muted">{t("family.card.scanOld")}</span>}
              </p>
              {scan.lat !== null && scan.lng !== null && (
                <a href={mapUrl(scan.lat, scan.lng)} target="_blank" rel="noopener noreferrer" className="w-fit font-semibold text-lake underline underline-offset-4">
                  {t("family.card.scanPlace")}
                </a>
              )}
              {scan.finder_phone && (
                <p>
                  {t("family.card.scanPhone")}{" "}
                  <a href={telHref(scan.finder_phone)} className="font-semibold tabular-nums underline underline-offset-4">{scan.finder_phone}</a>
                </p>
              )}
              {scan.message && <p className="wrap-anywhere">{t("family.card.scanMessage", { message: scan.message })}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
