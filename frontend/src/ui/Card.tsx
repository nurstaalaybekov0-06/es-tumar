import type { HTMLAttributes } from "react";

import { cn } from "./cn";

/** Поверхность на фоне sage: белая, с тонкой рамкой; без «одинаковой тени у каждой карточки». */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-md border border-line bg-paper p-3 sm:p-4", className)} {...rest} />;
}
