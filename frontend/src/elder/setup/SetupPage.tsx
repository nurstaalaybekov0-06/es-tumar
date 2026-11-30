import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { isLanguage } from "@/i18n";
import { playPhrase } from "@/lib/voice";
import { cn } from "@/ui/cn";

import { ElderLayout } from "../ElderLayout";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import { PERMISSIONS, permissionStatus, requestPermission, type PermissionKey, type PermissionStatus } from "./permissions";

const SYSTEM_ITEMS = ["location", "sos", "medical", "font", "homeScreen"] as const;
const OS_SETUP_KEY = "es.osSetup";

function readDone(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OS_SETUP_KEY) ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** `/app/setup` (ТЗ 4.3, 8.26): разрешения со статусами ✓/✗ и функции самого телефона с отметкой «Сделано». */
export function SetupPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const me = useDeviceMe();
  const [statuses, setStatuses] = useState<Partial<Record<PermissionKey, PermissionStatus>>>({});
  const [soundPlayed, setSoundPlayed] = useState(false);
  const [done, setDone] = useState(readDone);

  useEffect(() => {
    let active = true;
    void Promise.all(PERMISSIONS.map(async (key) => [key, await permissionStatus(key)] as const)).then((entries) => {
      if (active) setStatuses(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, []);

  async function ask(key: PermissionKey) {
    const status = await requestPermission(key);
    setStatuses((current) => ({ ...current, [key]: status }));
  }

  function toggle(item: string) {
    const next = { ...done, [item]: !done[item] };
    setDone(next);
    try {
      localStorage.setItem(OS_SETUP_KEY, JSON.stringify(next));
    } catch {
      // отметка просто не запомнится
    }
  }

  const finish = () => navigate(me.data?.consent_given ? "/app" : "/app/consent", { replace: true });
  const lang = isLanguage(i18n.language) ? i18n.language : "ky";

  return (
    <ElderLayout home>
      <h1 className="text-elder-h font-semibold">{t("elder.setup.title")}</h1>
      <p>{t("elder.setup.lead")}</p>

      <section aria-labelledby="perm-title" className="flex flex-col gap-4">
        <h2 id="perm-title" className="text-elder-lg font-semibold">
          {t("elder.setup.permissions")}
        </h2>
        <ul className="flex flex-col gap-4">
          {PERMISSIONS.map((key) => {
            const status = statuses[key];
            return (
              <li key={key} className="flex flex-col gap-3 rounded-lg border-2 border-line p-4">
                <p className="font-semibold">{t(`elder.setup.items.${key}`)}</p>
                {status && (
                  <p className={cn("font-semibold", status === "granted" ? "text-primary" : "text-ink")}>
                    <span aria-hidden="true">{status === "granted" ? "✓ " : status === "denied" ? "✗ " : ""}</span>
                    {t(`elder.setup.status.${status}`)}
                  </p>
                )}
                {status !== "granted" && status !== "unsupported" && (
                  <BigButton variant="neutral" onClick={() => void ask(key)}>
                    {t("elder.setup.allow")}
                  </BigButton>
                )}
              </li>
            );
          })}
          <li className="flex flex-col gap-3 rounded-lg border-2 border-line p-4">
            <p className="font-semibold">{t("elder.setup.items.sound")}</p>
            {soundPlayed && <p role="status">{t("elder.setup.soundPlayed")}</p>}
            <BigButton
              variant="neutral"
              onClick={() => {
                void playPhrase("sound_check", t("elder.thanks"), lang).finally(() => setSoundPlayed(true));
              }}
            >
              {t("elder.setup.check")}
            </BigButton>
          </li>
        </ul>
      </section>

      <section aria-labelledby="system-title" className="flex flex-col gap-4">
        <h2 id="system-title" className="text-elder-lg font-semibold">
          {t("elder.setup.system")}
        </h2>
        <p>{t("elder.setup.systemLead")}</p>
        <ul className="flex flex-col gap-4">
          {SYSTEM_ITEMS.map((item) => (
            <li key={item} className="flex flex-col gap-3 rounded-lg border-2 border-line p-4">
              <p>{t(`elder.setup.systemItems.${item}`)}</p>
              <BigButton variant={done[item] ? "primary" : "neutral"} aria-pressed={Boolean(done[item])} onClick={() => toggle(item)}>
                {done[item] ? t("elder.setup.doneMark") : t("elder.setup.done")}
              </BigButton>
            </li>
          ))}
        </ul>
      </section>

      <BigButton onClick={finish}>{t("elder.setup.finish")}</BigButton>
    </ElderLayout>
  );
}
