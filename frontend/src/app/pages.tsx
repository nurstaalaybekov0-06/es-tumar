import { lazy, Suspense } from "react";

// Тест часов — отдельный чанк: лендинг и страница нашедшего грузятся быстрее.
const GuestTest = lazy(() => import("@/public/GuestTest").then((m) => ({ default: m.GuestTest })));

export function GuestTestPage() {
  return (
    <Suspense fallback={null}>
      <GuestTest />
    </Suspense>
  );
}
