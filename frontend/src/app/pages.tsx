import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";

import { LoadingState } from "@/ui/states";

// Тест часов — отдельный чанк: лендинг и страница нашедшего грузятся быстрее.
const GuestTest = lazy(() => import("@/public/GuestTest").then((m) => ({ default: m.GuestTest })));

export function GuestTestPage() {
  const { t } = useTranslation();
  return (
    <Suspense fallback={<main className="mx-auto max-w-3xl px-4 py-6 sm:px-6"><LoadingState text={t("common.loading")} /></main>}>
      <GuestTest />
    </Suspense>
  );
}
