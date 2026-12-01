import { cn } from "@/ui/cn";

export type ElderVariant = "primary" | "danger" | "neutral";
export type ElderSize = "regular" | "large";

/** Кнопки пожилого (ТЗ 5.1): высота ≥ 72 px, шрифт ≥ 26 px, контраст ≥ 7:1, на всю ширину. */
export function elderButtonClass(variant: ElderVariant = "primary", className?: string, size: ElderSize = "regular"): string {
  return cn(
    "flex w-full items-center justify-center gap-3 rounded-lg px-6 py-3 text-center font-semibold select-none",
    size === "large" ? "min-h-control-xl text-elder-h" : "min-h-control-lg text-elder-lg",
    "motion-safe:transition-colors motion-safe:duration-150 disabled:cursor-not-allowed",
    variant === "primary" && "bg-primary text-on-primary hover:bg-primary-hover disabled:bg-line disabled:text-ink",
    // #B71C1C остаётся на рамке SOS. На более тёмной заливке белый текст достигает 7:1.
    variant === "danger" && "border-4 border-danger bg-danger-hover text-on-danger hover:border-danger-hover",
    variant === "neutral" && "border-2 border-ink bg-paper text-ink hover:bg-sage disabled:border-line disabled:text-ink-muted",
    className,
  );
}
