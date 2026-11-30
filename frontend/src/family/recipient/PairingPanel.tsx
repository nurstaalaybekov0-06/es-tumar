import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

const POLL_MS = 3000;

/** Код и QR для привязки телефона близкого (ТЗ 4.3); пока код показан — ждём подключения. */
export function PairingPanel({ rid, knownDevices = 0, onConnected }: { rid: string; knownDevices?: number; onConnected?: () => void }) {
  const { t, i18n } = useTranslation();
  const code = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST("/api/recipients/{rid}/pairing-code", { params: { path: { rid } } });
      if (error || !data) throw new Error("pairing");
      return data;
    },
  });
  const devices = useQuery({
    queryKey: ["devices", rid],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/recipients/{rid}/devices", { params: { path: { rid } } });
      if (error || !data) throw new Error("devices");
      return data;
    },
    enabled: code.isSuccess,
    refetchInterval: (query) => ((query.state.data?.length ?? 0) > knownDevices ? false : POLL_MS),
  });
  const connected = (devices.data?.length ?? 0) > knownDevices;
  useEffect(() => {
    if (connected) onConnected?.();
  }, [connected, onConnected]);

  if (!code.data) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p>{t("family.pairing.lead")}</p>
        {code.isError && <ErrorState message={t("family.pairing.error")} />}
        <Button onClick={() => code.mutate()} disabled={code.isPending}>
          {t("family.pairing.get")}
        </Button>
      </div>
    );
  }
  const expires = new Intl.DateTimeFormat(i18n.language === "ky" ? "ky-KG" : "ru-RU", { hour: "2-digit", minute: "2-digit" }).format(
    new Date(code.data.expires_at),
  );
  return (
    <div className="grid gap-6 rounded-md border border-line bg-paper p-4 sm:grid-cols-[auto_1fr] sm:p-6">
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-ink-muted">{t("family.pairing.code")}</p>
        <p className="font-display text-display font-semibold tracking-widest" aria-live="polite">
          {code.data.code.slice(0, 3)}&thinsp;{code.data.code.slice(3)}
        </p>
        <QRCodeSVG value={code.data.pair_url} size={176} marginSize={2} role="img" aria-label={t("family.pairing.qr")} />
      </div>
      <div className="flex flex-col gap-4">
        <ol className="list-decimal space-y-2 pl-5">
          <li>{t("family.pairing.steps.one")}</li>
          <li>{t("family.pairing.steps.two")}</li>
          <li>{t("family.pairing.steps.three")}</li>
        </ol>
        <p className="text-sm text-ink-muted">{t("family.pairing.expires", { time: expires })}</p>
        <p role="status" className={connected ? "font-semibold text-primary" : "text-ink-muted"}>
          {connected ? `✓ ${t("family.pairing.connected")}` : t("family.pairing.waiting")}
        </p>
        {!connected && (
          <Button variant="secondary" className="self-start" onClick={() => code.mutate()} disabled={code.isPending}>
            {t("family.pairing.new")}
          </Button>
        )}
      </div>
    </div>
  );
}
