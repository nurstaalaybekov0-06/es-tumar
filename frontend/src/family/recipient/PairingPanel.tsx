import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { api, type Schemas } from "@/api/client";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/states";

import { useExpired } from "./useExpired";
import { devicesQuery, fetchDevices } from "./useRecipient";

const POLL_MS = 3000;

export function PairingPanel({ rid, onConnected }: { rid: string; onConnected?: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const pairing = useMutation({
    mutationFn: async () => {
      const existing = await queryClient.fetchQuery(devicesQuery(rid));
      // В мастере уже подключённого телефона достаточно, даже если код истёк до ответа опроса.
      if (onConnected && existing.length > 0) return null;
      const { data, error } = await api.POST("/api/recipients/{rid}/pairing-code", { params: { path: { rid } } });
      if (error || !data) throw new Error("pairing");
      return { code: data, existingIds: new Set(existing.map((device) => device.id)) };
    },
    onSuccess: (attempt) => {
      if (!attempt) onConnected?.();
    },
  });

  if (pairing.data) {
    return (
      <PairingAttempt
        key={pairing.submittedAt}
        rid={rid}
        {...pairing.data}
        onConnected={onConnected}
        onNewCode={() => pairing.mutate()}
      />
    );
  }
  if (pairing.isSuccess) return <p role="status" className="font-semibold text-primary">{t("family.pairing.connected")}</p>;
  return (
    <div className="flex flex-col items-start gap-4">
      <p>{t("family.pairing.lead")}</p>
      {pairing.isError && <ErrorState message={t("family.pairing.error")} />}
      <Button onClick={() => pairing.mutate()} disabled={pairing.isPending}>
        {t("family.pairing.get")}
      </Button>
    </div>
  );
}

function PairingAttempt({
  rid, code, existingIds, onConnected, onNewCode,
}: {
  rid: string;
  code: Schemas["PairingCodeOut"];
  existingIds: ReadonlySet<string>;
  onConnected?: () => void;
  onNewCode: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const deadline = Date.parse(code.expires_at);
  const expired = useExpired(deadline);
  const pairingKey = ["pairing-devices", rid, code.expires_at] as const;
  const hasNewDevice = (devices?: Schemas["DeviceOut"][]) => devices?.some((device) => !existingIds.has(device.id)) ?? false;
  const devices = useQuery({
    queryKey: pairingKey,
    queryFn: ({ signal }) => fetchDevices(rid, signal),
    enabled: !expired,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: (query) => Date.now() < deadline && !hasNewDevice(query.state.data) ? POLL_MS : false,
  });
  const connected = hasNewDevice(devices.data);
  useEffect(() => {
    if (!connected) return;
    onConnected?.();
    void queryClient.invalidateQueries({ queryKey: devicesQuery(rid).queryKey });
  }, [connected, onConnected, queryClient, rid]);
  useEffect(() => {
    if (expired) void queryClient.cancelQueries({ queryKey: ["pairing-devices", rid, code.expires_at] });
  }, [expired, queryClient, rid, code.expires_at]);

  const statusId = useId();
  const status = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => status.current?.focus(), []);
  const expires = new Intl.DateTimeFormat(i18n.language === "ky" ? ["ky-KG", "ru-RU"] : "ru-RU", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(deadline);

  return (
    <div ref={status} tabIndex={-1} role="group" aria-labelledby={statusId} className="flex flex-col gap-4 rounded-md border border-line bg-paper p-4 sm:p-6">
      <p id={statusId} role="status" className={connected ? "font-semibold text-primary" : "text-ink-muted"}>
        {connected ? t("family.pairing.connected") : expired ? t("family.pairing.expired") : t("family.pairing.waiting")}
      </p>
      {connected || expired ? (
        (!connected || !onConnected) && (
          <Button variant={expired && onConnected ? "primary" : "secondary"} className="self-start" onClick={onNewCode}>
            {t("family.pairing.new")}
          </Button>
        )
      ) : (
        <div className="grid min-w-0 gap-6 sm:grid-cols-[auto_minmax(0,1fr)]">
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-ink-muted">{t("family.pairing.code")}</p>
            <p className="font-display text-3xl font-semibold tracking-widest sm:text-4xl">
              {code.code.slice(0, 3)}&thinsp;{code.code.slice(3)}
            </p>
            <QRCodeSVG value={code.pair_url} size={176} marginSize={4} role="img" aria-label={t("family.pairing.qr")} className="h-auto max-w-full" />
          </div>
          <div className="flex flex-col gap-4">
            <ol className="list-decimal space-y-2 pl-5">
              <li>{t("family.pairing.steps.one")}</li>
              <li>{t("family.pairing.steps.two")}</li>
              <li>{t("family.pairing.steps.three")}</li>
            </ol>
            <p className="text-sm text-ink-muted">{t("family.pairing.expires", { time: expires })}</p>
            {devices.isError && <p role="status" className="text-ink-muted">{t("family.pairing.pollError")}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
