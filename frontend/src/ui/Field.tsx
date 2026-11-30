import { useId, type InputHTMLAttributes, type ReactNode } from "react";

import { cn } from "./cn";

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
  error?: string | null;
};

/** Поле формы: подпись над полем, подсказка и ошибка связаны с полем через aria-describedby. */
export function Field({ label, hint, error, className, id, "aria-describedby": description, ...input }: FieldProps) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={fieldId} className="font-semibold">
        {label}
      </label>
      {hint && (
        <p id={hintId} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      <input
        id={fieldId}
        {...input}
        aria-invalid={error ? true : input["aria-invalid"]}
        aria-describedby={[hintId, errorId, description].filter(Boolean).join(" ") || undefined}
        className={cn(
          "min-h-control min-w-0 w-full rounded-md border-2 border-control-line bg-paper px-3 text-base text-ink",
          "placeholder:text-ink-muted hover:border-ink disabled:border-line disabled:bg-sage",
          error && "border-ink",
        )}
      />
      {error && (
        <p id={errorId} className="rounded-sm bg-apricot-soft px-2 py-1 text-sm font-semibold text-ink">
          {error}
        </p>
      )}
    </div>
  );
}
