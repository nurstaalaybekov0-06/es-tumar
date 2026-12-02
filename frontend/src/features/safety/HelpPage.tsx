import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

import { ElderLayout } from "@/elder/ElderLayout";
import { genderContext } from "@/elder/reminders/reminders";
import { BigButton } from "@/elder/ui/BigButton";
import { useDeviceMe } from "@/elder/useDeviceMe";
import { outbox } from "@/lib/outbox";

import { emergencyContacts } from "./contacts";
import { CallButtons, HomeCard } from "./ContactBlocks";
import { locateOnce } from "./heartbeat";
import { sendSos, type SosDeps, type SosKind, type SosPhase } from "./sos";

const browserDeps: Omit<SosDeps, "onPhase"> = {
  now: () => new Date(),
  online: () => navigator.onLine,
  locate: () => locateOnce(typeof navigator === "undefined" ? undefined : navigator.geolocation),
  post: async (body) => outbox().post({ kind: "sos", body }),
};

/** `/app/help` (ТЗ 5.2, 8.9.1): «Мне плохо», «Я потерялся», «Отмена»; после нажатия — звонок родным и адрес. */
export function HelpPage({ deps = browserDeps }: { deps?: Omit<SosDeps, "onPhase"> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useDeviceMe().data;
  const [phase, setPhase] = useState<SosPhase | null>(null);
  const started = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function start(kind: SosKind) {
    if (started.current) return; // второе нажатие не шлёт вторую тревогу
    started.current = true;
    void sendSos(kind, { ...deps, onPhase: (next) => { if (mounted.current) setPhase(next); } });
  }

  if (!me) return null; // RequireDevice уже загрузил профиль
  const contacts = emergencyContacts(me.relatives);

  if (phase === null) {
    return (
      <ElderLayout>
        <h1 className="text-elder-h font-semibold">{t("safety.helpTitle")}</h1>
        <BigButton variant="danger" size="large" onClick={() => start("sos")}>{t("safety.feelBad")}</BigButton>
        <BigButton variant="danger" size="large" onClick={() => start("lost")}>
          {t("safety.lost", { context: genderContext(me.grammatical_gender) })}
        </BigButton>
        <BigButton variant="neutral" onClick={() => void navigate("/app")}>{t("safety.cancel")}</BigButton>
      </ElderLayout>
    );
  }

  return (
    <ElderLayout>
      {phase === "sending" && <p role="status" className="text-elder-h font-semibold">{t("safety.sending")}</p>}
      {phase === "sent" && <p role="status" className="text-elder-h font-semibold">{t("safety.sent")}</p>}
      {phase === "offline" && (
        <div role="alert" className="flex flex-col gap-2 rounded-lg bg-apricot-soft p-4">
          <p className="text-elder-h font-semibold">{t("safety.offline")}</p>
          <p className="text-elder-lg">{t("safety.offlineRetry")}</p>
        </div>
      )}
      {phase === "failed" && (
        <p role="alert" className="rounded-lg bg-apricot-soft p-4 text-elder-h font-semibold">{t("safety.failed")}</p>
      )}
      <CallButtons relatives={contacts} />
      <HomeCard me={me} />
    </ElderLayout>
  );
}
