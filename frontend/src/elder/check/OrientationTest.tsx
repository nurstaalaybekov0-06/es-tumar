import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { useGameClock } from "../games/useGameClock";
import { BigButton } from "../ui/BigButton";
import { isOrientationAnswer, localParts, ORIENTATION_ORDER, PARTS, SEASONS, yearOptions, type OrientationAnswers, type OrientationKey } from "./orientation";
import { SpokenHeading } from "./SpokenHeading";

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
export function OrientationTest({ timeZone, onDone }: {
  timeZone: string;
  onDone: (metrics: OrientationMetrics, timing: { startedAt: Date; finishedAt: Date }) => void;
}) {
  const { t, i18n } = useTranslation();
  const [started, setStarted] = useState(false);
  const [index, setIndex] = useState(0);
  const progress = useRef({ index: 0, wrong: [] as OrientationKey[], answerMs: [] as number[], askedAt: 0, startedAt: new Date() });
  const clock = useGameClock();
  const locale = i18n.language === "ky" ? "ky-KG" : "ru-RU";
  const [years, setYears] = useState<number[]>([]);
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
    const run = progress.current;
    if (run.index !== index) return;
    const at = new Date();
    const now = clock.now();
    if (!isOrientationAnswer(key, value, localParts(at, timeZone))) run.wrong.push(key);
    run.answerMs.push(Math.max(0, Math.round(now - run.askedAt)));
    run.index += 1;
    run.askedAt = now;
    if (run.index < ORIENTATION_ORDER.length) {
      if (ORIENTATION_ORDER[run.index] === "year") setYears(yearOptions(localParts(at, timeZone).year));
      setIndex(run.index);
    } else {
      onDone(
        { score: ORIENTATION_ORDER.length - run.wrong.length, wrong: run.wrong, answer_ms: run.answerMs },
        { startedAt: run.startedAt, finishedAt: at },
      );
    }
  }

  if (!started) {
    return (
      <section className="flex flex-col gap-4">
        <SpokenHeading phrase="orientation_intro" text={t("orientation.noCalendar")} />
        <BigButton onClick={() => {
          progress.current.startedAt = new Date();
          progress.current.askedAt = clock.now();
          setStarted(true);
        }}>{t("orientation.start")}</BigButton>
      </section>
    );
  }

  const option = (label: string, value: OrientationAnswers[OrientationKey], extra?: string) => (
    <BigButton key={String(value)} variant="neutral" onClick={() => answer(value)} className={cn("text-elder", extra)}>
      <span className="min-w-0 wrap-anywhere">{label}</span>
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
    <section className="flex flex-col gap-4">
      <p className="text-ink-muted">{t("session.progress", { n: index + 1, total: ORIENTATION_ORDER.length })}</p>
      <SpokenHeading phrase={`orientation_${key}`} text={titles[key]} />
      {key === "weekday" && <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{weekdays.map((d, i) => option(d, i + 1))}</div>}
      {key === "month" && <div className="grid grid-cols-3 gap-4">{months.map((m, i) => option(m, i + 1, "min-w-0 px-1"))}</div>}
      {key === "year" && <div className="grid grid-cols-1 gap-4">{years.map((y) => option(String(y), y))}</div>}
      {key === "season" && (
        <div className="grid grid-cols-1 gap-4 min-[344px]:grid-cols-2">
          {SEASONS.map((s) => (
            <BigButton key={s} variant="neutral" onClick={() => answer(s)} className="min-h-tile flex-col">
              <span aria-hidden="true" className="text-[3rem] leading-none">{SEASON_ICON[s]}</span>
              {t(`orientation.seasons.${s}`)}
            </BigButton>
          ))}
        </div>
      )}
      {key === "part_of_day" && <div className="grid grid-cols-1 gap-4 min-[344px]:grid-cols-2">{PARTS.map((p) => option(t(`orientation.parts.${p}`), p))}</div>}
    </section>
  );
}
