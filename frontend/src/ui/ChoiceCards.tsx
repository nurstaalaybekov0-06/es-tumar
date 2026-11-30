import { useId, type ReactNode } from "react";

import { cn } from "./cn";

interface Choice<T extends string> {
  value: T;
  title: ReactNode;
  text?: ReactNode;
}

/** Выбор одного варианта карточками: нативные radio (стрелки, Tab, читалки экрана), вся карточка — область нажатия. */
export function ChoiceCards<T extends string>({
  legend,
  hint,
  name,
  value,
  choices,
  onChange,
  columns = 1,
  error,
}: {
  legend: ReactNode;
  hint?: ReactNode;
  name: string;
  value: T | null;
  choices: readonly Choice<T>[];
  onChange: (value: T) => void;
  columns?: 1 | 2 | 3;
  error?: string | null;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset className="min-w-0" aria-describedby={hintId}>
      <legend className="font-semibold">{legend}</legend>
      {hint && <p id={hintId} className="mt-1 text-sm text-ink-muted">{hint}</p>}
      <div className={cn("mt-3 grid gap-3", columns === 2 && "sm:grid-cols-2", columns === 3 && "md:grid-cols-3")}>
        {choices.map((choice) => (
          <label
            key={choice.value}
            className={cn(
              "flex cursor-pointer gap-3 rounded-md border-2 bg-paper p-4 motion-safe:transition-colors motion-safe:duration-150",
              value === choice.value ? "border-primary bg-primary-soft" : "border-control-line hover:border-ink",
            )}
          >
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              aria-labelledby={`${id}-${choice.value}-title`}
              aria-describedby={[choice.text && `${id}-${choice.value}-desc`, errorId].filter(Boolean).join(" ") || undefined}
              aria-invalid={error ? true : undefined}
              onChange={() => onChange(choice.value)}
              className="mt-1 size-5 shrink-0 accent-primary"
            />
            <span className="flex min-w-0 flex-col gap-1 wrap-anywhere">
              <span id={`${id}-${choice.value}-title`} className="font-semibold">{choice.title}</span>
              {choice.text && <span id={`${id}-${choice.value}-desc`} className="text-sm text-ink-muted">{choice.text}</span>}
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p id={errorId} className="mt-2 text-sm font-semibold text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
