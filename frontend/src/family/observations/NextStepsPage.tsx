import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";

import { api, type Schemas } from "@/api/client";
import { ReportButton } from "@/family/report/ReportButton";
import { Markdown } from "@/lib/markdown";
import { Button, ButtonLink } from "@/ui/Button";
import { cn } from "@/ui/cn";
import { ErrorState, LoadingState } from "@/ui/states";

import { signalTone, TONE_CLASS } from "../recipient/levels";
import { useRecipient } from "../recipient/useRecipient";
import { overviewKey } from "../recipient/useRecipientData";
import { IADL_AREAS, signalsKey, useQuestionnaires } from "./api";

const SECTIONS = ["where", "bring", "ask", "why", "dont", "meanwhile"] as const;
const CONTENT = import.meta.glob<string>("/src/content/*/nextSteps/*.md", { query: "?raw", import: "default", eager: true });

function section(lang: string, name: string): string {
  return CONTENT[`/src/content/${lang}/nextSteps/${name}.md`] ?? CONTENT[`/src/content/ru/nextSteps/${name}.md`] ?? "";
}

/** `/family/:rid/next-steps` (ТЗ 8.24.3–8.24.4): уровень и почему, маршрут к врачу; «Срочно сегодня» — красный блок. */
export function NextStepsPage() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const lang = i18n.language === "ky" ? "ky" : "ru";
  const queryClient = useQueryClient();
  const recipient = useRecipient(rid);
  const independent = recipient.data?.support_level === "independent";
  const iadl = useQuestionnaires(rid, "iadl8", independent);
  const queryKey = [...signalsKey(rid), lang] as const;
  const signals = useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<Schemas["SignalsOut"]> => {
      const { data, error } = await api.GET("/api/recipients/{rid}/signals", { params: { path: { rid }, query: { lang } }, signal });
      if (error || !data) throw new Error("signals");
      return data;
    },
  });
  const resolve = useMutation({
    mutationFn: async (lang: "ru" | "ky") => {
      const { data, error } = await api.POST("/api/recipients/{rid}/acute/resolve", { params: { path: { rid }, query: { lang } } });
      if (error || !data) throw new Error("resolve");
      return data;
    },
    onSuccess: async (data, resolvedLang) => {
      await queryClient.cancelQueries({ queryKey: [...signalsKey(rid), resolvedLang], exact: true });
      queryClient.setQueryData([...signalsKey(rid), resolvedLang], data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: signalsKey(rid), predicate: (query) => query.queryKey[2] !== resolvedLang }),
        queryClient.invalidateQueries({ queryKey: overviewKey(rid) }),
        queryClient.invalidateQueries({ queryKey: ["alerts", rid] }),
      ]);
    },
  });

  if (signals.isPending) return <LoadingState text={t("common.loading")} />;
  if (!signals.data) return <ErrorState message={t("family.nextSteps.loadError")} actions={<Button onClick={() => void signals.refetch()}>{t("common.retry")}</Button>} />;
  const s = signals.data;
  const urgent = s.level === "urgent";
  const reasons = s.sources.flatMap((source) =>
    source.status === "warn" ? source.reasons.map((r) => ({ ...r, title: source.title, source: source.key })) : [],
  );
  const lastIadl = iadl.data?.find((q) => q.valid);
  const lostAreas = IADL_AREAS.filter((area) => lastIadl?.flags.includes(`iadl_loss:${area}`)).length;
  const suggestSupported = independent && lostAreas >= 2;
  const locale = lang === "ky" ? "ky-KG" : "ru-RU";
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" });
  const acuteDate = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: recipient.data?.timezone });

  return (
    <article className="flex max-w-3xl flex-col gap-6">
      {urgent ? (
        <section aria-labelledby="urgent-title" className="flex flex-col gap-3 rounded-lg bg-danger p-5 text-on-danger sm:p-6">
          <h1 id="urgent-title" className="font-display text-2xl font-semibold sm:text-3xl">{s.title}</h1>
          <p className="max-w-prose text-lg">{s.text}</p>
          <a href="tel:103" className="flex min-h-control-lg w-fit items-center rounded-md bg-paper px-6 text-lg font-semibold text-danger">103</a>
        </section>
      ) : (
        <header className={cn("flex flex-col gap-2 rounded-lg p-5 sm:p-6", TONE_CLASS[signalTone(s.level)])}>
          <p className="text-sm font-semibold">{t("family.nextSteps.title")}</p>
          <h1 className="font-display text-2xl font-semibold sm:text-3xl">{s.title}</h1>
          <p className="max-w-prose">{s.text}</p>
        </header>
      )}

      {signals.isRefetchError && <ErrorState message={t("family.nextSteps.loadError")} actions={<Button onClick={() => void signals.refetch()}>{t("common.retry")}</Button>} />}

      {(urgent || s.acute_window_until) && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-paper p-4">
          <p>{t("family.nextSteps.resolveHint")}</p>
          {resolve.isError && <ErrorState message={t("family.nextSteps.resolveError")} />}
          <Button variant="secondary" className="self-start" disabled={resolve.isPending} onClick={() => {
            if (window.confirm(t("family.nextSteps.resolveConfirm"))) resolve.mutate(lang);
          }}>{t("family.nextSteps.resolve")}</Button>
        </div>
      )}

      <section aria-labelledby="why-title" className="flex flex-col gap-3">
        <h2 id="why-title" className="text-xl font-semibold">{t("family.nextSteps.why")}</h2>
        {!urgent && reasons.length === 0 ? (
          <p>{t("family.nextSteps.noReasons")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {urgent && (
              <li className="flex flex-col rounded-md border border-line bg-paper p-3 sm:flex-row sm:justify-between sm:gap-4">
                <span>{t("family.nextSteps.acuteReason")}</span>
                {s.acute_since && <time dateTime={s.acute_since} className="shrink-0 text-sm text-ink-muted">{acuteDate.format(new Date(s.acute_since))}</time>}
              </li>
            )}
            {reasons.map((r) => (
              <li key={`${r.source}-${r.code}-${r.date}`} className="flex flex-col rounded-md border border-line bg-paper p-3 sm:flex-row sm:justify-between sm:gap-4">
                <span><span className="text-ink-muted">{r.title}: </span>{r.text}</span>
                <time dateTime={r.date} className="shrink-0 text-sm text-ink-muted">{date.format(new Date(`${r.date}T00:00:00Z`))}</time>
              </li>
            ))}
          </ul>
        )}
      </section>

      {suggestSupported && (
        <div className="flex flex-col gap-2 rounded-md border-2 border-lake bg-lake-soft p-4">
          <p>{t("family.nextSteps.supportedHint")}</p>
          <ButtonLink to={`/family/${rid}/settings`} variant="secondary" className="self-start">{t("family.nextSteps.toSettings")}</ButtonLink>
        </div>
      )}

      <section className="flex flex-col gap-2 rounded-md border-2 border-lake bg-lake-soft p-4">
        <p>{t("family.report.hint")}</p>
        <ReportButton rid={rid} />
      </section>

      {SECTIONS.map((name) => (
        <section key={name} className="rounded-md border border-line bg-paper p-4 sm:p-5">
          <Markdown source={section(lang, name)} />
        </section>
      ))}
    </article>
  );
}
