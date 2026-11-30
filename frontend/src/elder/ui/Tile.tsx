import type { ReactNode } from "react";
import { Link } from "react-router";

import { cn } from "@/ui/cn";

/** Плитка главного экрана (ТЗ 5.1): ≥ 140 px, иконка всегда с подписью. */
export function Tile({ to, icon, label, badge, className }: { to: string; icon: ReactNode; label: string; badge?: string; className?: string }) {
  return (
    <Link
      to={to}
      className={cn(
        "relative flex min-h-tile flex-col items-center justify-center gap-3 rounded-lg border-2 border-ink bg-paper p-4 text-center text-elder-lg font-semibold",
        "hover:bg-sage motion-safe:transition-colors motion-safe:duration-150",
        className,
      )}
    >
      <span aria-hidden="true" className="text-primary">
        {icon}
      </span>
      <span>{label}</span>
      {badge && <span className="absolute top-2 right-2 rounded-full bg-primary px-3 py-0.5 text-elder text-on-primary">{badge}</span>}
    </Link>
  );
}
