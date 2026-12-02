import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";

import type { Schemas } from "@/api/client";
import { mapUrl } from "@/family/card/api";
import { AlertRow } from "@/family/recipient/AlertRow";
import { useExpired } from "@/family/recipient/useExpired";
import { recipientKey, useRecipient } from "@/family/recipient/useRecipient";
import { minutesOf } from "@/features/checks/checkin";
import { checkinConfig } from "@/features/checks/checkinConfig";
import { locateOnce, type Fix } from "@/features/safety/heartbeat";
import { Markdown } from "@/lib/markdown";
import { formatAgo } from "@/lib/time";
import { Button } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { Field } from "@/ui/Field";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

import { historyQuery, locationKey, locationQuery, patchChecklists, patchRecipient, sliderRadius, staleAt, type RecipientPatch } from "./api";
import { OS_SETUP_ITEMS, safetyConfig, type OsSetupItem } from "./safetyConfig";
import type { Point } from "./SafetyMap";

type Recipient = Schemas["RecipientOut"];
type Locate = () => Promise<Fix | null>;

// Leaflet и карты — отдельный чанк: грузятся, только когда открыт этот раздел (ТЗ 15.1).
const HomeMap = lazy(() => import("./SafetyMap").then((m) => ({ default: m.HomeMap })));
const WhereMap = lazy(() => import("./SafetyMap").then((m) => ({ default: m.WhereMap })));

const OS_CONTENT = import.meta.glob<string>("/src/content/*/os-setup/*.md", { query: "?raw", import: "default", eager: true });
function osInstruction(lang: string, item: OsSetupItem): string {
  return OS_CONTENT[`/src/content/${lang}/os-setup/${item}.md`] ?? OS_CONTENT[`/src/content/ru/os-setup/${item}.md`] ?? "";
}

const browserLocate: Locate = () => locateOnce(typeof navigator === "undefined" ? undefined : navigator.geolocation);

/**
 * `/family/:rid/safety` (ТЗ 6.1): дом и зона на карте, где сейчас, падения, утренняя отметка,
 * «Если приложение закрыто» (8.26) и история событий.
 */
export function SafetyPage({ locate = browserLocate }: { locate?: Locate }) {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <h1 className="font-display text-2xl font-semibold sm:text-3xl">{t("family.safety.title")}</h1>
      {recipient.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : recipient.isError ? (
        <ErrorState message={t("family.safety.loadError")} actions={<Button onClick={() => void recipient.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <div key={rid} className="flex flex-col gap-10">
          <HomeSection recipient={recipient.data} locate={locate} />
          <WhereSection recipient={recipient.data} />
          <FallSection recipient={recipient.data} />
          <CheckinSection recipient={recipient.data} />
          <OsSetupSection recipient={recipient.data} />
          <HistorySection rid={rid} />
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 rounded-md border border-line bg-paper p-4 sm:p-6">
      <h2 id={id} className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Saved({ show }: { show: boolean }) {
  const { t } = useTranslation();
  return <p role="status" className={show ? "font-semibold text-primary" : "sr-only"}>{show ? t("family.safety.saved") : ""}</p>;
}

function usePatch(rid: string) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: rid },
    mutationFn: (body: RecipientPatch) => patchRecipient(rid, body),
    onSuccess: (data) => {
      queryClient.setQueryData(recipientKey(rid), data);
      void queryClient.invalidateQueries({ queryKey: locationKey(rid) });
      void queryClient.invalidateQueries({ queryKey: ["recipients"] });
    },
  });
}

function homeOf(recipient: Recipient): Point | null {
  return recipient.home_lat != null && recipient.home_lng != null ? { lat: recipient.home_lat, lng: recipient.home_lng } : null;
}

function coords(point: Point): string {
  return `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
}

function HomeSection({ recipient, locate }: { recipient: Recipient; locate: Locate }) {
  const { t } = useTranslation();
  const patch = usePatch(recipient.id);
  const initialRadius = sliderRadius(recipient.safe_zone_radius_m);
  const [point, setPoint] = useState(() => homeOf(recipient));
  const [address, setAddress] = useState(recipient.home_address ?? "");
  const [radius, setRadius] = useState(initialRadius);
  const [enabled, setEnabled] = useState(recipient.safe_zone_enabled);
  const [locating, setLocating] = useState(false);
  const [locateFailed, setLocateFailed] = useState(false);
  const { min, max, step } = safetyConfig.radius;

  function changed<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      patch.reset();
    };
  }
  const pick = changed(setPoint);

  async function here() {
    setLocating(true);
    setLocateFailed(false);
    const fix = await locate();
    setLocating(false);
    if (fix) pick({ lat: fix.lat, lng: fix.lng });
    else setLocateFailed(true);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const body: RecipientPatch = {
      home_address: address.trim() || null,
      home_lat: point?.lat ?? null,
      home_lng: point?.lng ?? null,
      safe_zone_enabled: enabled && point !== null,
    };
    // Радиус больше 2000 м (из API) не перезаписываем, пока ползунок не трогали.
    if (radius !== initialRadius) body.safe_zone_radius_m = radius;
    patch.mutate(body);
  }

  return (
    <Section title={t("family.safety.home.title")}>
      <p className="text-ink-muted">{t("family.safety.home.lead")}</p>
      <form noValidate onSubmit={submit} className="flex flex-col gap-5">
        <Suspense fallback={<LoadingState text={t("family.safety.mapLoading")} nested />}>
          <HomeMap point={point} radius={radius} label={t("family.safety.home.map")} onPick={pick} />
        </Suspense>
        <div className="flex flex-wrap items-center gap-3">
          <p className="tabular-nums">{point ? t("family.safety.home.point", { coords: coords(point) }) : t("family.safety.home.noPoint")}</p>
          <Button variant="secondary" onClick={() => void here()} disabled={locating}>
            {locating ? t("family.safety.home.locating") : t("family.safety.home.myLocation")}
          </Button>
        </div>
        {locateFailed && <p role="alert" className="rounded-md bg-apricot-soft px-3 py-2 font-semibold">{t("family.safety.home.locateFailed")}</p>}
        <Field
          label={t("family.safety.home.address")}
          hint={t("family.safety.home.addressHint")}
          value={address}
          maxLength={300}
          onChange={(event) => changed(setAddress)(event.target.value)}
        />
        <label className="flex flex-col gap-1.5">
          <span className="font-semibold">{t("family.safety.home.radius", { meters: radius })}</span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={radius}
            aria-valuetext={t("family.safety.home.meters", { meters: radius })}
            onChange={(event) => changed(setRadius)(Number(event.target.value))}
            className="h-10 w-full max-w-md accent-primary"
          />
        </label>
        <div className="flex flex-col">
          <Checkbox
            checked={enabled && point !== null}
            disabled={point === null}
            onChange={(event) => changed(setEnabled)(event.target.checked)}
            label={t("family.safety.home.zone")}
          />
          <p className="pl-9 text-sm text-ink-muted">{point ? t("family.safety.home.zoneHint") : t("family.safety.home.zoneNeedsPoint")}</p>
        </div>
        {patch.isError && <ErrorState message={t("family.safety.saveError")} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={patch.isPending}>{t("family.safety.home.save")}</Button>
          <Saved show={patch.isSuccess} />
        </div>
      </form>
    </Section>
  );
}

function WhereSection({ recipient }: { recipient: Recipient }) {
  const { t, i18n } = useTranslation();
  const location = useQuery(locationQuery(recipient.id));
  const data = location.data;
  return (
    <Section title={t("family.safety.where.title")}>
      {location.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : !data ? (
        <ErrorState message={t("family.safety.where.loadError")} actions={<Button onClick={() => void location.refetch()}>{t("common.retry")}</Button>} />
      ) : (
        <>
          {data.last ? (
            <div className="flex flex-col gap-1">
              <p className="font-semibold">
                {t("family.safety.where.updated", { time: formatAgo(new Date(data.last.at), i18n.language) })}
                {data.last.accuracy_m != null && (
                  <span className="font-normal text-ink-muted"> · {t("family.safety.where.accuracy", { meters: Math.round(data.last.accuracy_m) })}</span>
                )}
              </p>
              {data.safe_zone_enabled && <p>{t(`family.safety.where.zone.${data.geofence_state}`)}</p>}
              <a
                href={mapUrl(data.last.lat, data.last.lng)}
                target="_blank"
                rel="noopener noreferrer"
                className="w-fit font-semibold text-lake underline underline-offset-4"
              >
                {t("family.safety.where.openMap")}
              </a>
            </div>
          ) : (
            <p>{t("family.safety.where.none")}</p>
          )}
          <StaleHint key={data.last?.at ?? "none"} deadline={data.last ? staleAt(data.last.at) : 0} />
          <Suspense fallback={<LoadingState text={t("family.safety.mapLoading")} nested />}>
            <WhereMap
              last={data.last ? { lat: data.last.lat, lng: data.last.lng } : null}
              track={data.points}
              home={data.home_lat != null && data.home_lng != null ? { lat: data.home_lat, lng: data.home_lng } : null}
              radius={data.safe_zone_radius_m}
              label={t("family.safety.where.map", { count: data.points.length })}
            />
          </Suspense>
        </>
      )}
    </Section>
  );
}

/** Точка старше 30 минут или её нет — подсказка про геопозицию средствами телефона (ТЗ 8.26). */
function StaleHint({ deadline }: { deadline: number }) {
  const { t } = useTranslation();
  const stale = useExpired(deadline);
  return stale ? <p className="rounded-md border-2 border-apricot bg-apricot-soft px-3 py-2">{t("family.safety.where.stale")}</p> : null;
}

function FallSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const patch = usePatch(recipient.id);
  return (
    <Section title={t("family.safety.fall.title")}>
      <Checkbox
        checked={patch.isPending ? Boolean(patch.variables.fall_detection_enabled) : recipient.fall_detection_enabled}
        disabled={patch.isPending}
        onChange={(event) => patch.mutate({ fall_detection_enabled: event.target.checked })}
        label={t("family.safety.fall.toggle")}
      />
      <ul className="flex list-disc flex-col gap-1 pl-6">
        {(["open", "carry", "notBracelet", "falseAlarm"] as const).map((key) => <li key={key}>{t(`family.safety.fall.limits.${key}`)}</li>)}
      </ul>
      <p className="text-sm text-ink-muted">
        {t("family.safety.fall.sensor")}{" "}
        <Link to={`/family/${recipient.id}/settings`} className="font-semibold text-lake underline underline-offset-4">
          {t("family.safety.fall.settings")}
        </Link>
      </p>
      {patch.isError && <ErrorState message={t("family.safety.saveError")} />}
      <Saved show={patch.isSuccess} />
    </Section>
  );
}

const MORNING_MINUTES = minutesOf(checkinConfig.morningStart) ?? 0;

function CheckinSection({ recipient }: { recipient: Recipient }) {
  const { t } = useTranslation();
  const patch = usePatch(recipient.id);
  const [enabled, setEnabled] = useState(recipient.checkin_enabled);
  const [deadline, setDeadline] = useState(recipient.checkin_deadline.slice(0, 5));
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const minutes = minutesOf(deadline);
    if (minutes === null || minutes <= MORNING_MINUTES) {
      setError(t("family.safety.checkin.deadlineInvalid", { time: checkinConfig.morningStart }));
      return;
    }
    setError(null);
    patch.mutate({ checkin_enabled: enabled, checkin_deadline: deadline });
  }

  return (
    <Section title={t("family.safety.checkin.title")}>
      <p>{t("family.safety.checkin.lead", { time: checkinConfig.morningStart })}</p>
      {recipient.support_level === "supervised" && <p className="text-ink-muted">{t("family.safety.checkin.supervised")}</p>}
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Checkbox checked={enabled} onChange={(event) => { setEnabled(event.target.checked); patch.reset(); }} label={t("family.safety.checkin.toggle")} />
        <Field
          type="time"
          label={t("family.safety.checkin.deadline")}
          hint={t("family.safety.checkin.deadlineHint", { time: checkinConfig.defaultDeadline })}
          value={deadline}
          disabled={!enabled}
          onChange={(event) => { setDeadline(event.target.value); patch.reset(); }}
          error={error}
          className="max-w-xs"
        />
        {patch.isError && <ErrorState message={t("family.safety.saveError")} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" disabled={patch.isPending}>{t("family.safety.checkin.save")}</Button>
          <Saved show={patch.isSuccess} />
        </div>
      </form>
    </Section>
  );
}

function OsSetupSection({ recipient }: { recipient: Recipient }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const marks = recipient.os_setup;
  const save = useMutation({
    scope: { id: `${recipient.id}-checklists` },
    mutationFn: ({ item, done }: { item: OsSetupItem; done: boolean }) => patchChecklists(recipient.id, { os_setup: { [item]: done } }),
    onSuccess: (data) => {
      queryClient.setQueryData<Recipient>(recipientKey(recipient.id), (current) => current && { ...current, ...data });
    },
  });
  const pending = save.isPending ? save.variables : undefined;
  const doneOf = (item: OsSetupItem) => (pending?.item === item ? pending.done : Boolean(marks[item]));
  const doneCount = OS_SETUP_ITEMS.filter(doneOf).length;
  return (
    <Section title={t("family.safety.os.title")}>
      <p className="rounded-md bg-lake-soft px-4 py-3">{t("family.safety.os.lead")}</p>
      <p className="font-semibold">{t("family.safety.os.progress", { done: doneCount, total: OS_SETUP_ITEMS.length })}</p>
      <ul className="flex flex-col divide-y divide-line">
        {OS_SETUP_ITEMS.map((item) => (
          <li key={item} className="flex flex-col gap-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <p id={`os-${item}`} className="font-semibold">
                <span aria-hidden="true" className={doneOf(item) ? "text-primary" : "text-ink-muted"}>{doneOf(item) ? "✓ " : "○ "}</span>
                {t(`family.safety.os.items.${item}`)}
              </p>
              <Checkbox
                checked={doneOf(item)}
                disabled={save.isPending}
                onChange={(event) => save.mutate({ item, done: event.target.checked })}
                label={t("family.safety.os.done")}
                aria-describedby={`os-${item}`}
              />
            </div>
            <details className="rounded-md bg-sage px-4 py-2">
              <summary className="min-h-control-small cursor-pointer py-2 font-semibold text-lake">{t("family.safety.os.howTo")}</summary>
              <div className="flex flex-col gap-3 pb-2">
                <Markdown source={osInstruction(i18n.language, item)} headingClassName="font-semibold" />
              </div>
            </details>
          </li>
        ))}
      </ul>
      {save.isError && <ErrorState message={t("family.safety.saveError")} />}
    </Section>
  );
}

function HistorySection({ rid }: { rid: string }) {
  const { t, i18n } = useTranslation();
  const history = useInfiniteQuery(historyQuery(rid, i18n.language === "ky" ? "ky" : "ru"));
  const items = history.data?.pages.flatMap((page) => page.items);
  return (
    <Section title={t("family.safety.history.title")}>
      {history.isPending ? (
        <LoadingState text={t("common.loading")} nested />
      ) : !items ? (
        <ErrorState message={t("family.safety.history.loadError")} actions={<Button onClick={() => void history.refetch()}>{t("common.retry")}</Button>} />
      ) : items.length === 0 ? (
        <EmptyState text={t("family.safety.history.none")} />
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line px-4">
          {items.map((alert) => (
            <li key={alert.id}><AlertRow alert={alert} rid={rid} /></li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Link to={`/family/${rid}/alerts`} className="font-semibold text-lake underline underline-offset-4">{t("family.safety.history.all")}</Link>
        <Link to={`/family/${rid}/card`} className="font-semibold text-lake underline underline-offset-4">{t("family.safety.history.scans")}</Link>
      </div>
    </Section>
  );
}
