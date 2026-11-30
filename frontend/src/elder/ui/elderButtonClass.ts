import { cn } from "@/ui/cn";

export type ElderVariant = "primary" | "danger" | "neutral";

/** Кнопки пожилого (ТЗ 5.1): высота ≥ 72 px, шрифт ≥ 26 px, контраст ≥ 7:1, на всю ширину. */
export function elderButtonClass(variant: ElderVariant = "primary", className?: string): string {
  return cn(
    "flex min-h-control-lg w-full items-center justify-center gap-3 rounded-lg px-6 py-3 text-center text-elder-lg font-semibold select-none",
    "motion-safe:transition-colors motion-safe:duration-150 disabled:cursor-not-allowed",
    variant === "primary" && "bg-primary text-on-primary hover:bg-primary-hover disabled:bg-line disabled:text-ink-muted",
    variant === "danger" && "bg-danger text-on-danger hover:bg-danger-hover",
    variant === "neutral" && "border-2 border-ink bg-paper text-ink hover:bg-sage disabled:border-line disabled:text-ink-muted",
    className,
  );
}
