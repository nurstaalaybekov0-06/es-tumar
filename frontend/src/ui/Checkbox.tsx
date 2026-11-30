import type { InputHTMLAttributes, ReactNode } from "react";

import { cn } from "./cn";

/** Флажок с подписью: вся строка — область нажатия ≥ 48 px. */
export function Checkbox({ label, className, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={cn("flex min-h-control cursor-pointer items-start gap-3 py-2", className)}>
      <input type="checkbox" className="mt-0.5 size-6 shrink-0 accent-primary" {...input} />
      <span>{label}</span>
    </label>
  );
}
