import type { ReactNode } from "react";

import { cn } from "./cn";

/** Загрузка: круг-индикатор + текст о том, что происходит. */
export function LoadingState({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-4 py-12 text-center", className)}>
      <span
        aria-hidden="true"
        className="size-12 animate-spin-slow rounded-full border-4 border-primary-soft border-t-primary"
      />
      <p role="status" className="text-lg">
        {text}
      </p>
    </div>
  );
}

/** Ошибка: что случилось и что делать (действие — кнопкой). */
export function ErrorState({ message, actions, className }: { message: string; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-4 rounded-md border-2 border-apricot bg-apricot-soft p-5", className)}>
      <p role="alert" className="text-lg font-semibold">
        {message}
      </p>
      {actions && <div className="flex flex-col gap-3 sm:flex-row">{actions}</div>}
    </div>
  );
}

/** Пусто: приглашение к действию. */
export function EmptyState({ text, action, className }: { text: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-start gap-4 rounded-md border-2 border-dashed border-line p-6", className)}>
      <p className="text-lg">{text}</p>
      {action}
    </div>
  );
}
