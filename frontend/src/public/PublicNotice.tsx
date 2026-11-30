import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ButtonLink } from "@/ui/Button";

import { PublicLayout } from "./PublicLayout";

export function PublicNotice({ title, message, showPrivacyLink }: {
  title: string;
  message?: string;
  showPrivacyLink?: boolean;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <PublicLayout showPrivacyLink={showPrivacyLink}>
      <section className="max-w-prose py-6">
        <h1 ref={heading} tabIndex={-1} className="font-display text-3xl font-semibold">{title}</h1>
        {message && <p className="mt-4 text-lg">{message}</p>}
        <ButtonLink to="/" className="mt-6 max-sm:w-full">
          {t("common.toMain")}
        </ButtonLink>
      </section>
    </PublicLayout>
  );
}
