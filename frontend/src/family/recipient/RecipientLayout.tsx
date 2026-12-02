import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { NavLink, Outlet, useLocation, useMatch, useParams } from "react-router";

import { cn } from "@/ui/cn";

import { useRecipient } from "./useRecipient";
import { useOverview } from "./useRecipientData";

const TABS = [
  { to: "", key: "overview", end: true },
  { to: "tests", key: "tests", end: false },
  { to: "games", key: "games", end: false },
  { to: "observations", key: "observations", end: false },
  { to: "reminders", key: "reminders", end: false },
  { to: "messages", key: "messages", end: false },
  { to: "relatives", key: "relatives", end: false },
  { to: "safety", key: "safety", end: false },
  { to: "card", key: "card", end: false },
  { to: "alerts", key: "alerts", end: false },
  { to: "settings", key: "settings", end: false },
] as const;

/** Страницы близкого: имя и разделы (обзор, тесты, игры, наблюдения, напоминания, сообщения, родные, безопасность, карточка, тревоги, настройки). */
export function RecipientLayout() {
  const { t, i18n } = useTranslation();
  const { rid = "" } = useParams();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const isOverview = Boolean(useMatch("/family/:rid"));
  const profile = useRecipient(rid, !isOverview);
  const overview = useOverview(rid, i18n.language, isOverview);
  const recipient = isOverview ? overview.data?.recipient : profile.data;
  useLayoutEffect(() => {
    const strip = nav.current;
    const active = strip?.querySelector('[aria-current="page"]');
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const viewport = strip.getBoundingClientRect();
    const tab = active.getBoundingClientRect();
    if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left;
    if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right;
  }, [pathname, i18n.language]);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {recipient && (
        <div className="wrap-anywhere">
          <p className="font-display text-2xl font-semibold sm:text-3xl">{recipient.display_name}</p>
          <p className="text-ink-muted">{recipient.full_name}</p>
        </div>
      )}
      <nav ref={nav} aria-label={t("family.tabs.label")} className="-mx-4 overflow-x-auto border-b border-line px-4 sm:mx-0 sm:px-0">
        <ul className="flex min-w-max gap-1">
          {TABS.map(({ to, key, end }) => (
            <li key={key}>
              <NavLink
                to={to === "" ? `/family/${rid}` : `/family/${rid}/${to}`}
                end={end}
                className={({ isActive }) =>
                  cn(
                    "-mb-px flex min-h-control-small items-center border-b-3 px-3 font-semibold motion-safe:transition-colors motion-safe:duration-150",
                    isActive ? "border-primary text-primary" : "border-transparent text-ink hover:bg-sage",
                  )
                }
              >
                {t(`family.tabs.${key}`)}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet context={{ overview }} />
    </div>
  );
}
