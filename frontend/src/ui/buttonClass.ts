import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "neutral" | "quiet" | "danger";
export type ButtonSize = "md" | "lg";

const BASE =
  "inline-flex items-center justify-center gap-2 text-center font-semibold select-none " +
  "transition-colors duration-150 ease-out disabled:cursor-not-allowed aria-disabled:cursor-not-allowed";

const VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-hover " +
    "disabled:bg-line disabled:text-ink-muted aria-disabled:bg-line aria-disabled:text-ink-muted",
  secondary:
    "border-2 border-primary bg-paper text-primary hover:bg-primary-soft " +
    "disabled:border-line disabled:text-ink-muted disabled:hover:bg-paper",
  neutral:
    "border-2 border-line bg-paper text-ink hover:border-ink " +
    "disabled:text-ink-muted disabled:hover:border-line",
  quiet: "text-lake underline-offset-4 hover:underline disabled:text-ink-muted disabled:no-underline",
  danger: "bg-danger text-on-danger hover:bg-danger-hover disabled:bg-line disabled:text-ink-muted",
};

const SIZE: Record<ButtonSize, string> = {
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
  return cn(BASE, VARIANT[variant], variant !== "quiet" && SIZE[size], variant === "quiet" && "min-h-control px-1 text-lg", block && "w-full", className);
}
