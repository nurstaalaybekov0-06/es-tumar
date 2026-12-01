import { useTranslation } from "react-i18next";
import { NavLink, Outlet, useParams } from "react-router";

import { cn } from "@/ui/cn";

import { useRecipient } from "./useRecipient";

const TABS = [
  { to: "", key: "overview", end: true },
  { to: "tests", key: "tests", end: false },
  { to: "games", key: "games", end: false },
  { to: "observations", key: "observations", end: false },
  { to: "alerts", key: "alerts", end: false },
  { to: "settings", key: "settings", end: false },
] as const;

/** Страницы близкого: имя и разделы (обзор, тесты, игры, наблюдения, тревоги, настройки). */
export function RecipientLayout() {
  const { t } = useTranslation();
  const { rid = "" } = useParams();
  const recipient = useRecipient(rid);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="font-display text-2xl font-semibold sm:text-3xl">{recipient.data?.display_name ?? " "}</p>
        {recipient.data && <p className="text-ink-muted">{recipient.data.full_name}</p>}
      </div>
      <nav aria-label={t("family.tabs.label")} className="-mx-4 overflow-x-auto border-b border-line px-4 sm:mx-0 sm:px-0">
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
      <Outlet />
    </div>
  );
}
