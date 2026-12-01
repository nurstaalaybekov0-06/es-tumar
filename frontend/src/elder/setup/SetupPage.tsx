import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { playAudio, stopSpeech } from "@/lib/voice";
import { cn } from "@/ui/cn";

import { ElderLayout } from "../ElderLayout";
import { BigButton } from "../ui/BigButton";
import { useDeviceMe } from "../useDeviceMe";
import { PERMISSIONS, permissionStatus, requestPermission, type PermissionKey, type PermissionStatus } from "./permissions";
import soundCheck from "./sound-check.wav?inline";

const SYSTEM_ITEMS = ["location", "sos", "medical", "font"] as const;
const PLATFORMS = ["android", "iphone"] as const;
const STEPS = ["open", "set"] as const;
type SystemItem = (typeof SYSTEM_ITEMS)[number] | "homeScreen";
const MENU_SYMBOLS: Record<SystemItem, string> = { homeScreen: "⋮", location: "⌖", sos: "!", medical: "+", font: "Aa" };

function readDone(key: string): Partial<Record<SystemItem, boolean>> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function PhoneMenu({ item, platform }: { item: SystemItem; platform: (typeof PLATFORMS)[number] }) {
  const share = item === "homeScreen" && platform === "iphone";
  return (
    <div aria-hidden="true" className="flex items-center gap-2 text-elder font-semibold">
      <div className="flex h-12 min-w-9 items-center justify-center rounded-sm border-2 border-ink bg-paper px-1">
        {share ? <span className="relative top-1 h-4 w-4 border-2 border-ink"><span className="absolute -top-4 left-0 bg-paper leading-none">↑</span></span> : MENU_SYMBOLS[item]}
      </div>
      <span>→</span>
      <div className="grid gap-1 rounded-sm border-2 border-ink bg-paper p-1.5">
        <span className="h-1 w-7 rounded-full bg-ink-muted" />
        <span className="h-2 w-7 rounded-full bg-primary" />
        <span className="h-1 w-7 rounded-full bg-ink-muted" />
      </div>
    </div>
  );
}

function PhoneInstruction({ item, done, toggle }: { item: SystemItem; done: boolean; toggle: () => void }) {
  const { t } = useTranslation();
  return (
    <li className="flex flex-col gap-4 rounded-lg border-2 border-line p-4">
      <p id={`setup-item-${item}`} className="font-semibold">{t(`elder.setup.systemItems.${item}`)}</p>
      {PLATFORMS.map((platform) => (
        <div key={platform} className="rounded-md bg-sage p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="font-semibold">{t(`elder.setup.platform.${platform}`)}</p>
            <PhoneMenu item={item} platform={platform} />
          </div>
          <ol className="list-decimal space-y-2 ps-6">
            {STEPS.map((step) => <li key={step}>{t(`elder.setup.steps.${item}.${platform}.${step}`)}</li>)}
          </ol>
        </div>
      ))}
      <BigButton variant={done ? "primary" : "neutral"} aria-pressed={done} aria-describedby={`setup-item-${item}`} onClick={toggle}>
        {done && <span aria-hidden="true">✓</span>}
        {t("elder.setup.done")}
      </BigButton>
    </li>
  );
}

function Checklist({ recipientId, finish }: { recipientId: string; finish: () => void }) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const requests = useRef(new Set<PermissionKey>());
  const [pending, setPending] = useState<readonly PermissionKey[]>([]);
  const [statuses, setStatuses] = useState<Partial<Record<PermissionKey, PermissionStatus>>>({});
  const [sound, setSound] = useState<"granted" | "failed" | null>(null);
  const storageKey = `es.osSetup.${recipientId}`;
  const [done, setDone] = useState(() => readDone(storageKey));

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all(PERMISSIONS.map(async (key) => [key, await permissionStatus(key)] as const)).then((entries) => {
      if (active) setStatuses((current) => ({ ...Object.fromEntries(entries), ...current }));
    });
    return () => {
      active = false;
      stopSpeech();
    };
  }, []);

  async function ask(key: PermissionKey) {
    if (requests.current.has(key)) return;
    requests.current.add(key);
    setPending([...requests.current]);
    // Без await перед запросом: iOS проверяет, что вызов сделан прямо из тапа.
    const status = await requestPermission(key);
    setStatuses((current) => ({ ...current, [key]: status }));
    requests.current.delete(key);
    setPending([...requests.current]);
  }

  function toggle(item: SystemItem) {
    const next = { ...done, ...readDone(storageKey), [item]: !done[item] };
    setDone(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // В этой вкладке отметка остаётся доступна.
    }
  }

  return (
    <ElderLayout>
      <h1 ref={heading} tabIndex={-1} className="text-elder-h font-semibold">{t("elder.setup.title")}</h1>
      <p>{t("elder.setup.lead")}</p>
      <BigButton variant="neutral" onClick={finish}>{t("elder.setup.skip")}</BigButton>

      <section aria-labelledby="perm-title" className="flex flex-col gap-4">
        <h2 id="perm-title" className="text-elder-h font-semibold">
          {t("elder.setup.permissions")}
        </h2>
        <ul className="flex flex-col gap-4">
          <PhoneInstruction item="homeScreen" done={done.homeScreen === true} toggle={() => toggle("homeScreen")} />
          {PERMISSIONS.map((key) => {
            const status = statuses[key];
            const asking = pending.includes(key);
            return (
              <li key={key} className="flex flex-col gap-4 rounded-lg border-2 border-line p-4">
                <p id={`setup-permission-${key}`} className="font-semibold">{t(`elder.setup.items.${key}`)}</p>
                {key === "notifications" && <p>{t("elder.setup.notificationHint")}</p>}
                <p role="status" className={cn("font-semibold", status === "granted" && "text-primary")}>
                  {asking || !status ? t("common.loading") : (
                    <>
                      <span aria-hidden="true">{status === "granted" ? "✓ " : "✗ "}</span>
                      {t(`elder.setup.status.${status}`)}
                    </>
                  )}
                </p>
                {status && status !== "granted" && status !== "unsupported" && (
                  <BigButton
                    variant="neutral"
                    aria-describedby={`setup-permission-${key}`}
                    disabled={asking}
                    onClick={() => void ask(key)}
                  >
                    {t("elder.setup.allow")}
                  </BigButton>
                )}
              </li>
            );
          })}
          <li className="flex flex-col gap-4 rounded-lg border-2 border-line p-4">
            <p id="setup-sound" className="font-semibold">{t("elder.setup.items.sound")}</p>
            {sound && (
              <p role="status">
                <span aria-hidden="true">{sound === "granted" ? "✓ " : "✗ "}</span>
                {t(sound === "granted" ? "elder.setup.soundPlayed" : "elder.setup.soundFailed")}
              </p>
            )}
            <BigButton variant="neutral" aria-describedby="setup-sound" onClick={() => {
              void playAudio(soundCheck).then((played) => setSound(played ? "granted" : "failed"));
            }}>
              {t("elder.setup.check")}
            </BigButton>
          </li>
        </ul>
      </section>

      <section aria-labelledby="system-title" className="flex flex-col gap-4">
        <h2 id="system-title" className="text-elder-h font-semibold">
          {t("elder.setup.system")}
        </h2>
        <p>{t("elder.setup.systemLead")}</p>
        <ul className="flex flex-col gap-4">
          {SYSTEM_ITEMS.map((item) => (
            <PhoneInstruction key={item} item={item} done={done[item] === true} toggle={() => toggle(item)} />
          ))}
        </ul>
      </section>

      <BigButton onClick={finish}>{t("elder.setup.finish")}</BigButton>
    </ElderLayout>
  );
}

/** /app/setup (ТЗ 4.3, 8.26). Отметки функций телефона хранятся локально для каждого подопечного. */
export function SetupPage() {
  const navigate = useNavigate();
  const { data } = useDeviceMe();
  if (!data) return null;
  return (
    <Checklist
      key={data.id}
      recipientId={data.id}
      finish={() => void navigate(data.consent_given ? "/app" : "/app/consent", { replace: true })}
    />
  );
}
