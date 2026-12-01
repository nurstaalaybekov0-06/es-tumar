import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/ui/cn";

import { BigButton, BigLink } from "./ui/BigButton";

function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/**
 * Каркас экранов пожилого (ТЗ 5.1): шрифт 22 px, белый фон, «Домой» на всех экранах, кроме главного.
 * В занятии и «Домой», и «Выйти» закрывают сессию с сохранением (ТЗ 5.1, 8.5).
 */
export function ElderLayout({
  children,
  home = false,
  exit,
  className,
}: {
  children: ReactNode;
  home?: boolean;
  exit?: { label: string; onExit: () => void };
  className?: string;
}) {
  const { t } = useTranslation();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  return (
    <div className="min-h-dvh bg-paper text-elder text-ink">
      {!online && (
        <p role="status" className="bg-apricot-soft px-4 py-3 text-center font-semibold">
          {t("elder.offline")}
        </p>
      )}
      <main className={cn("mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-6", className)}>
        {!home && (
          exit ? (
            <nav className="grid grid-cols-1 gap-4 min-[344px]:grid-cols-2">
              <BigButton variant="neutral" onClick={exit.onExit}>{t("elder.home")}</BigButton>
              <BigButton variant="neutral" onClick={exit.onExit}>{exit.label}</BigButton>
            </nav>
          ) : (
            <BigLink to="/app" variant="neutral">{t("elder.home")}</BigLink>
          )
        )}
        {children}
      </main>
    </div>
  );
}
