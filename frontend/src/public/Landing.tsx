import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { LanguageSwitch } from "@/app/LanguageSwitch";

const MODES = [
  { key: "notice", icon: "🔍" },
  { key: "support", icon: "🤝" },
  { key: "activities", icon: "🧩" },
] as const;

/** Лендинг `/` (ТЗ 7.1): логотип, одна фраза, три режима, три кнопки, дисклеймер и «Приватность». */
export function Landing() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <img src="/icons/logo.svg" alt="" width={56} height={56} className="size-14 rounded-2xl" />
          <span className="text-4xl font-bold">{t("common.appName")}</span>
        </div>
        <LanguageSwitch />
      </header>

      <main className="mt-8 flex-1">
        <h1 className="text-3xl leading-tight font-bold sm:text-4xl">{t("landing.tagline")}</h1>

        <section aria-labelledby="modes-title" className="mt-8">
          <h2 id="modes-title" className="sr-only">
            {t("landing.modesTitle")}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-3">
            {MODES.map(({ key, icon }) => (
              <li key={key} className="rounded-2xl border-2 border-ink/15 p-4">
                <span aria-hidden="true" className="text-4xl">
                  {icon}
                </span>
                <h3 className="mt-2 text-xl font-bold">{t(`landing.modes.${key}.title`)}</h3>
                <p className="mt-1 text-base">{t(`landing.modes.${key}.text`)}</p>
              </li>
            ))}
          </ul>
        </section>

        <nav aria-label={t("common.appName")} className="mt-8 flex flex-col gap-4">
          <Link
            to="/test"
            className="flex min-h-[72px] items-center justify-center rounded-2xl bg-primary px-6 py-3 text-center text-xl font-bold text-primary-ink"
          >
            {t("landing.cta.test")}
          </Link>
          <Link
            to="/auth/login"
            className="flex min-h-[72px] items-center justify-center rounded-2xl border-2 border-primary px-6 py-3 text-center text-xl font-bold text-primary"
          >
            {t("landing.cta.family")}
          </Link>
          <Link
            to="/app/pair"
            className="flex min-h-[72px] items-center justify-center rounded-2xl border-2 border-ink px-6 py-3 text-center text-xl font-bold text-ink"
          >
            {t("landing.cta.elder")}
          </Link>
        </nav>
      </main>

      <footer className="mt-10 border-t border-ink/15 pt-4 text-base">
        <p>{t("common.disclaimer")}</p>
        <Link to="/privacy" className="mt-2 inline-flex min-h-12 items-center font-semibold underline">
          {t("landing.privacy")}
        </Link>
      </footer>
    </div>
  );
}
