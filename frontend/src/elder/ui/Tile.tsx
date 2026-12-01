import type { ReactNode } from "react";
import { Link } from "react-router";

import { cn } from "@/ui/cn";

/** Плитка главного экрана (ТЗ 5.1): ≥ 140 px, иконка всегда с подписью. */
export function Tile({ to, icon, label, badge, className }: { to: string; icon: ReactNode; label: string; badge?: string; className?: string }) {
  return (
    <Link
      to={to}
      className={cn(
        "flex min-h-tile flex-col items-center justify-center gap-3 rounded-lg border-2 border-ink bg-paper py-4 text-center text-elder font-semibold sm:px-4 sm:text-elder-lg",
        "hover:bg-sage motion-safe:transition-colors motion-safe:duration-150",
        className,
      )}
    >
      <span aria-hidden="true" className="text-primary">
        {icon}
      </span>
      <span className="w-full wrap-anywhere">{label}</span>
      {badge && <span className="max-w-full rounded-full bg-primary px-3 py-0.5 text-elder wrap-anywhere text-on-primary">{badge}</span>}
    </Link>
  );
}
