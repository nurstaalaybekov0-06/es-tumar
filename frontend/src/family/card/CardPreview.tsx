import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";

import type { Language } from "@/i18n";

/** Предпросмотр карточки в кошелёк 85×55 мм (ТЗ 8.17.1): тексты на двух языках, выбранный — первым. */
export function CardPreview({
  name,
  phones,
  memory,
  url,
  lang,
}: {
  name: string;
  phones: { name: string; phone: string }[];
  memory: boolean;
  url: string | null;
  lang: Language;
}) {
  const { t, i18n } = useTranslation();
  const first = i18n.getFixedT(lang);
  const second = i18n.getFixedT(lang === "ky" ? "ru" : "ky");
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="font-semibold">{t("family.card.preview")}</figcaption>
      <div className="flex aspect-[85/55] w-full max-w-md gap-3 overflow-hidden rounded-lg border-2 border-dashed border-ink bg-paper p-3 text-ink">
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs leading-tight sm:text-sm">
          <p className="font-semibold">{first("card.mayNeedHelp")}</p>
          <p className="text-ink-muted">{second("card.mayNeedHelp")}</p>
          <p className="mt-1 truncate font-display text-xl font-semibold sm:text-2xl">{name || "—"}</p>
          {memory && <p>{first("card.memoryLine")}</p>}
          {phones.map((phone) => (
            <p key={phone.phone} className="truncate font-semibold tabular-nums">{phone.name}: {phone.phone}</p>
          ))}
          <p className="mt-auto text-[0.7rem] font-semibold sm:text-xs">{first("card.scanQr")}</p>
        </div>
        <div className="flex w-2/5 shrink-0 items-start justify-center">
          {url ? (
            <QRCodeSVG value={url} marginSize={2} role="img" aria-label={t("family.card.qr")} className="h-auto w-full" />
          ) : (
            <p className="flex aspect-square w-full items-center justify-center rounded-md border border-line p-1 text-center text-xs text-ink-muted">
              {t("family.card.qrLater")}
            </p>
          )}
        </div>
      </div>
    </figure>
  );
}
