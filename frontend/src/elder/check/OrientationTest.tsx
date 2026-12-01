import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { useGameClock } from "../games/useGameClock";
import { BigButton } from "../ui/BigButton";
import { localParts, ORIENTATION_ORDER, PARTS, scoreOrientation, SEASONS, yearOptions, type OrientationAnswers, type OrientationKey } from "./orientation";

const SEASON_ICON = { winter: "❄️", spring: "🌷", summer: "☀️", autumn: "🍂" } as const;

export interface OrientationMetrics {
  score: number;
  wrong: OrientationKey[];
  answer_ms: number[];
}

/**
 * Ориентация во времени (ТЗ 8.20): 5 вопросов крупными кнопками, часов и даты на экране нет.
 * Правильность — по местному времени подопечного в момент ответа.
 */
export function OrientationTest({ timeZone, onDone }: { timeZone: string; onDone: (metrics: OrientationMetrics) => void }) {
  const { t, i18n } = useTranslation();
  const [started, setStarted] = useState(false);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Partial<OrientationAnswers>>({});
  const [times, setTimes] = useState<number[]>([]);
  const [askedAt, setAskedAt] = useState(0);
  const clock = useGameClock();
  const locale = i18n.language === "ky" ? "ky-KG" : "ru-RU";
  const [years] = useState(() => yearOptions(new Date().getFullYear()));
  const weekdays = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    return Array.from({ length: 7 }, (_, i) => format.format(new Date(Date.UTC(2024, 0, 1 + i)))); // 1 января 2024 — понедельник
  }, [locale]);
  const months = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, i) => format.format(new Date(Date.UTC(2024, i, 15))));
  }, [locale]);

  const key = ORIENTATION_ORDER[index]!;
  function answer(value: OrientationAnswers[OrientationKey]) {
    const next = { ...answers, [key]: value } as Partial<OrientationAnswers>;
    const spent = [...times, Math.max(0, Math.round(clock.now() - askedAt))];
    setAnswers(next);
    setTimes(spent);
    setAskedAt(clock.now());
    if (index < ORIENTATION_ORDER.length - 1) {
      setIndex(index + 1);
      return;
    }
    const result = scoreOrientation(next as OrientationAnswers, localParts(new Date(), timeZone));
    onDone({ ...result, answer_ms: spent });
  }

  if (!started) {
    return (
      <section className="flex flex-col gap-6">
        <h1 className="text-elder-h font-semibold">{t("orientation.noCalendar")}</h1>
        <BigButton onClick={() => { setStarted(true); setAskedAt(clock.now()); }}>{t("orientation.start")}</BigButton>
      </section>
    );
  }

  const option = (label: string, value: OrientationAnswers[OrientationKey], extra?: string) => (
    <BigButton key={String(value)} variant="neutral" onClick={() => answer(value)} className={cn("text-elder", extra)}>
      {label}
    </BigButton>
  );
  const titles: Record<OrientationKey, string> = {
    weekday: t("orientation.weekday"),
    month: t("orientation.month"),
    year: t("orientation.year"),
    season: t("orientation.season"),
    part_of_day: t("orientation.partOfDay"),
  };
  return (
    <section className="flex flex-col gap-6" aria-live="polite">
      <p className="text-ink-muted">{index + 1} / 5</p>
      <h1 className="text-elder-h font-semibold">{titles[key]}</h1>
      {key === "weekday" && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{weekdays.map((d, i) => option(d, i + 1))}</div>}
      {key === "month" && <div className="grid grid-cols-3 gap-3">{months.map((m, i) => option(m, i + 1, "px-2 text-base"))}</div>}
      {key === "year" && <div className="grid grid-cols-1 gap-3">{years.map((y) => option(String(y), y))}</div>}
      {key === "season" && (
        <div className="grid grid-cols-2 gap-3">
          {SEASONS.map((s) => (
            <BigButton key={s} variant="neutral" onClick={() => answer(s)} className="min-h-tile flex-col">
              <span aria-hidden="true" className="text-[3rem] leading-none">{SEASON_ICON[s]}</span>
              {t(`orientation.seasons.${s}`)}
            </BigButton>
          ))}
        </div>
      )}
      {key === "part_of_day" && <div className="grid grid-cols-2 gap-3">{PARTS.map((p) => option(t(`orientation.parts.${p}`), p))}</div>}
    </section>
  );
}
