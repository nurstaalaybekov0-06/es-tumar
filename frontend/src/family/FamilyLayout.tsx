import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet, useLocation } from "react-router";

import { LanguageSwitch } from "@/app/LanguageSwitch";
import { cn } from "@/ui/cn";
import { Logo } from "@/ui/Logo";

const NAV = [
  { to: "/family", key: "recipients", end: true },
  { to: "/family/account", key: "account", end: false },
] as const;

/** Каркас кабинета семьи: шапка (знак, разделы, язык), содержимое, дисклеймер. Mobile-first. */
export function FamilyLayout() {
  const { t } = useTranslation();
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    main.current?.focus();
  }, [pathname]);
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#family-main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded-md focus:bg-paper focus:p-3">
        {t("family.skipToContent")}
      </a>
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <Link to="/family" className="rounded-md" aria-label={t("family.title")}>
            <Logo label={t("common.appName")} />
          </Link>
          <nav aria-label={t("family.nav.label")} className="order-last flex w-full gap-1 sm:order-none sm:w-auto">
            {NAV.map(({ to, key, end }) => (
              <NavLink
                key={key}
                to={to}
                end={end}
                className={({ isActive }) =>
                  cn(
                    "flex min-h-control-small items-center rounded-md px-3 font-semibold motion-safe:transition-colors motion-safe:duration-150",
                    isActive ? "bg-primary-soft text-primary" : "text-ink hover:bg-sage",
                  )
                }
              >
                {t(`family.nav.${key}`)}
              </NavLink>
            ))}
          </nav>
          <LanguageSwitch className="ml-auto" />
        </div>
      </header>
      <main id="family-main" ref={main} tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
      <footer className="border-t border-line bg-paper">
        <p className="mx-auto max-w-6xl px-4 py-5 text-sm text-ink-muted sm:px-6">{t("common.disclaimer")}</p>
      </footer>
    </div>
  );
}
