import { useLayoutEffect, useRef, type ReactNode } from "react";

import { PublicLayout } from "@/public/PublicLayout";

/** Вход, регистрация, сброс: узкая колонка, заголовок получает фокус при открытии. */
export function AuthLayout({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [title]);
  return (
    <PublicLayout>
      <section className="max-w-md py-4 sm:py-8">
        <h1 ref={heading} tabIndex={-1} className="font-display text-2xl font-semibold sm:text-3xl">
          {title}
        </h1>
        {lead && <p className="mt-3 wrap-anywhere text-ink-muted">{lead}</p>}
        <div className="mt-6">{children}</div>
      </section>
    </PublicLayout>
  );
}
