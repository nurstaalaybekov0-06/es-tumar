import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "neutral" | "quiet" | "danger";
export type ButtonSize = "compact" | "md" | "lg";

const BASE =
  "inline-flex items-center gap-2 py-2 font-semibold select-none " +
  "motion-safe:transition-colors motion-safe:duration-150 ease-out disabled:cursor-not-allowed";

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-primary text-on-primary hover:not-disabled:bg-primary-hover active:not-disabled:bg-primary-hover " +
    "disabled:bg-sage disabled:text-ink-muted",
  secondary:
    "border-2 border-primary bg-paper text-primary hover:bg-primary-soft " +
    "disabled:border-line disabled:bg-sage disabled:text-ink-muted",
  neutral:
    "border-2 border-control-line bg-paper text-ink hover:border-ink hover:bg-sage " +
    "aria-pressed:border-lake aria-pressed:bg-lake-soft aria-pressed:text-lake aria-pressed:hover:border-lake " +
    "disabled:border-line disabled:bg-sage disabled:text-ink-muted",
  quiet: "rounded-sm text-lake underline underline-offset-4 hover:bg-lake-soft disabled:bg-transparent disabled:text-ink-muted disabled:no-underline",
  danger: "bg-danger text-on-danger hover:bg-danger-hover disabled:bg-line disabled:text-ink-muted",
};

const SIZE: Record<ButtonSize, string> = {
  compact: "min-h-control rounded-md px-3 text-base",
  md: "min-h-control rounded-md px-5 text-lg",
  lg: "min-h-control-lg rounded-md px-6 text-lg",
};

export interface ButtonStyleProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  className?: string;
}

export function buttonClass({ variant = "primary", size = "md", block = false, className }: ButtonStyleProps): string {
  return cn(
    BASE, VARIANT[variant],
    variant === "quiet" ? "min-h-control px-2 text-start text-base" : cn("justify-center text-center", SIZE[size]),
    block && "w-full", className,
  );
}
