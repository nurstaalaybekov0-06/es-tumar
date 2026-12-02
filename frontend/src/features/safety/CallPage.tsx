import { useTranslation } from "react-i18next";

import { ElderLayout } from "@/elder/ElderLayout";
import { BigAnchor } from "@/elder/ui/BigButton";
import { useDeviceMe } from "@/elder/useDeviceMe";

import { callable, telHref, type DeviceRelative } from "./contacts";

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function Avatar({ relative }: { relative: DeviceRelative }) {
  if (relative.avatar_url) {
    return <img src={relative.avatar_url} alt="" className="size-24 shrink-0 rounded-full object-cover" />;
  }
  return (
    <span aria-hidden="true" className="flex size-24 shrink-0 items-center justify-center rounded-full bg-sage text-elder-h font-semibold">
      {initials(relative.name)}
    </span>
  );
}

/** `/app/call` (ТЗ 5.2): родные с телефоном, экстренные первыми; «Позвонить» — `tel:`, работает без интернета. */
export function CallPage() {
  const { t } = useTranslation();
  const me = useDeviceMe().data;
  if (!me) return null;
  const relatives = callable(me.relatives);
  return (
    <ElderLayout>
      <h1 className="text-elder-h font-semibold">{t("elder.tile.call")}</h1>
      {relatives.length === 0 ? (
        <p className="text-elder-lg">{t("safety.noRelatives")}</p>
      ) : (
        <ul className="flex flex-col gap-6">
          {relatives.map((relative) => (
            <li key={relative.id} className="flex flex-col gap-3 rounded-lg border-2 border-ink p-4">
              <div className="flex items-center gap-4">
                <Avatar relative={relative} />
                <div className="flex min-w-0 flex-col">
                  <h2 className="text-elder-h font-semibold wrap-anywhere">{relative.name}</h2>
                  <p className="text-elder-lg">{t(`family.relatives.relations.${relative.relation}`)}</p>
                </div>
              </div>
              <BigAnchor href={telHref(relative.phone ?? "")} aria-label={t("safety.callName", { name: relative.name })}>
                {t("safety.call")}
              </BigAnchor>
            </li>
          ))}
        </ul>
      )}
    </ElderLayout>
  );
}
