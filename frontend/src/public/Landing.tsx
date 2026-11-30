import { useTranslation } from "react-i18next";

import { ButtonLink } from "@/ui/Button";

import { HeroClock } from "./HeroClock";
import { PublicLayout } from "./PublicLayout";

const MODES = [
  { key: "notice", tone: "bg-primary-soft text-primary", path: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" },
  { key: "support", tone: "bg-lake-soft text-lake", path: "M5 17c2-2 2-4 2-7a5 5 0 0 1 10 0c0 3 0 5 2 7H5Z M10 20a2 2 0 0 0 4 0" },
  { key: "activities", tone: "bg-apricot-soft text-ink", path: "M3 5h18v12H10l-5 3v-3H3V5Z M7 9h10 M7 13h7" },
] as const;

/** Лендинг `/` (ТЗ 7.1, docs/design.md): одна фраза, главное действие — тест часов, рисунок с разбором, три режима. */
export function Landing() {
  const { t } = useTranslation();
  return (
    <PublicLayout wide homeLink={false}>
      <section className="grid items-center gap-8 pt-4 pb-10 md:grid-cols-2 lg:gap-16 lg:pt-12 lg:pb-16">
        <div>
          <h1 className="max-w-hero-heading font-display text-2xl font-semibold tracking-tight sm:text-3xl lg:text-display">
            {t("landing.tagline")}
          </h1>
          <nav aria-label={t("common.appName")} className="mt-6 flex max-w-lg flex-col items-start">
            <ButtonLink to="/test" size="lg" block className="mb-2">
              {t("landing.cta.test")}
            </ButtonLink>
            <ButtonLink to="/auth/login" variant="quiet" className="-mx-2">
              {t("landing.cta.family")}
            </ButtonLink>
            <ButtonLink to="/app/pair" variant="quiet" className="-mx-2">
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
          {MODES.map(({ key, tone, path }) => (
            <li key={key} className="flex gap-4">
              <span className={`grid size-9 shrink-0 place-items-center rounded-full ${tone}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                  <path d={path} />
                </svg>
              </span>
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
