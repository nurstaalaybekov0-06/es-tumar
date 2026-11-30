import { cn } from "./cn";

/**
 * Знак «Эс»: круг-түндүк — светлый круг в куполе юрты с перекрещенными дугами; он же отсылает к циферблату теста.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={cn("shrink-0", className)} aria-hidden="true" focusable="false">
      <circle cx="24" cy="24" r="21" fill="var(--color-primary)" />
      <circle cx="24" cy="24" r="16" fill="none" stroke="var(--color-paper)" strokeWidth="2.5" />
      <g fill="none" stroke="var(--color-apricot)" strokeWidth="2.2" strokeLinecap="round">
        <path d="M12 19 Q24 23 36 19" />
        <path d="M11 24.5 Q24 28.5 37 24.5" />
        <path d="M12 30 Q24 34 36 30" />
        <path d="M19 12 Q23 24 19 36" />
        <path d="M29 12 Q25 24 29 36" />
      </g>
    </svg>
  );
}

export function Logo({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-3", className)}>
      <LogoMark className="size-11" />
      <span className="font-display text-2xl font-semibold tracking-tight">{label}</span>
    </span>
  );
}
