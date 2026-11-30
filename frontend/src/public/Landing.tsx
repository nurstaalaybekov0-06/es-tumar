import { useTranslation } from "react-i18next";

import { ButtonLink } from "@/ui/Button";

import { HeroClock } from "./HeroClock";
import { PublicLayout } from "./PublicLayout";

// Цвет точки кодирует режим, а не украшает: «заметить» — зелёный, «поддержать» — синий, «занятия» — абрикос.
const MODES = [
  { key: "notice", dot: "bg-primary" },
  { key: "support", dot: "bg-lake" },
  { key: "activities", dot: "bg-apricot" },
] as const;

/** Лендинг `/` (ТЗ 7.1, docs/design.md): одна фраза, главное действие — тест часов, рисунок с разбором, три режима. */
export function Landing() {
  const { t } = useTranslation();
  return (
    <PublicLayout wide homeLink={false}>
      <section className="grid items-center gap-10 pt-4 pb-10 lg:grid-cols-[1.15fr_1fr] lg:gap-16 lg:pt-12 lg:pb-16">
        <div>
          <h1 className="max-w-[18ch] font-display text-2xl font-semibold tracking-tight sm:text-3xl lg:text-display">
            {t("landing.tagline")}
          </h1>
          <nav aria-label={t("common.appName")} className="mt-8 flex max-w-lg flex-col gap-3">
            <ButtonLink to="/test" size="lg" block className="sm:text-xl">
              {t("landing.cta.test")}
            </ButtonLink>
            <ButtonLink to="/auth/login" variant="secondary" size="lg" block>
              {t("landing.cta.family")}
            </ButtonLink>
            <ButtonLink to="/app/pair" variant="neutral" size="lg" block>
              {t("landing.cta.elder")}
            </ButtonLink>
          </nav>
        </div>
        <HeroClock />
      </section>

      <section aria-labelledby="modes-title" className="border-t border-line pt-10">
        <h2 id="modes-title" className="font-display text-2xl font-semibold">
          {t("landing.modesTitle")}
        </h2>
        <ul className="mt-6 grid gap-8 md:grid-cols-3">
          {MODES.map(({ key, dot }) => (
            <li key={key} className="flex gap-4">
              <span aria-hidden="true" className={`mt-2 size-3 shrink-0 rounded-full ${dot}`} />
              <div>
                <h3 className="text-xl font-semibold">{t(`landing.modes.${key}.title`)}</h3>
                <p className="mt-2 max-w-prose text-ink-muted">{t(`landing.modes.${key}.text`)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </PublicLayout>
  );
}
