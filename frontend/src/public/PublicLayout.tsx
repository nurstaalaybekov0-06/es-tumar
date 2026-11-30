import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { LanguageSwitch } from "@/app/LanguageSwitch";
import { Logo } from "@/ui/Logo";

/** Каркас публичных страниц: шапка (знак + язык), содержимое, подвал с дисклеймером. */
export function PublicLayout({
  children,
  wide = false,
  homeLink = true,
  showDisclaimer = true,
  showPrivacyLink = true,
}: {
  children: ReactNode;
  wide?: boolean;
  /** На самой главной знак — не ссылка (лишняя остановка Tab). */
  homeLink?: boolean;
  /** Страница уже показывает дисклеймер рядом с результатом — в подвале не повторяем. */
  showDisclaimer?: boolean;
  showPrivacyLink?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className={`mx-auto flex w-full items-center justify-between gap-4 px-4 py-4 sm:px-6 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
        {homeLink ? (
          <Link to="/" className="rounded-md" aria-label={t("common.toMain")}>
            <Logo label={t("common.appName")} />
          </Link>
        ) : (
          <Logo label={t("common.appName")} />
        )}
        <LanguageSwitch />
      </header>
      <main className={`mx-auto w-full flex-1 px-4 pb-12 sm:px-6 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>{children}</main>
      <footer className="border-t border-line bg-paper">
        <div className={`mx-auto flex w-full flex-col gap-2 px-4 py-6 text-sm text-ink-muted sm:flex-row sm:items-center sm:justify-between sm:px-6 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
          {showDisclaimer && <p className="max-w-prose">{t("common.disclaimer")}</p>}
          {showPrivacyLink && (
            <Link to="/privacy" className="flex min-h-control-small w-fit items-center rounded-sm font-semibold text-lake underline underline-offset-4 hover:text-ink">
              {t("landing.privacy")}
            </Link>
          )}
        </div>
      </footer>
    </div>
  );
}
