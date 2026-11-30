import type { ReactNode, Ref } from "react";

import { cn } from "./cn";

/** Загрузка: статичный индикатор и сообщение об ожидании. */
export function LoadingState({
  text,
  hint,
  headingRef,
  nested = false,
  className,
}: {
  text: string;
  hint?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  nested?: boolean;
  className?: string;
}) {
  return (
    <div role="status" className={cn("flex items-start gap-4 rounded-md border border-line bg-paper p-5 sm:p-6", className)}>
      <span
        aria-hidden="true"
        className="mt-1 size-6 shrink-0 rounded-full border-2 border-dashed border-lake"
      />
      <div>
        {nested ? <p className="text-xl font-semibold">{text}</p> : (
          <h1 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-xl font-semibold">{text}</h1>
        )}
        {hint && <p className="mt-2 text-ink-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** Ошибка: что случилось и что делать (действие — кнопкой). */
export function ErrorState({ message, actions, className }: { message: string; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-4 rounded-md border-2 border-apricot bg-apricot-soft p-5", className)}>
      <p role="alert" className="text-base">
        {message}
      </p>
      {actions && <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">{actions}</div>}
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
