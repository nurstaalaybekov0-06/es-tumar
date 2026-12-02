import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;

/** Расписание задано с точностью до минуты. Пересчитываем доступность отметки на её границе. */
export function useReminderNow(fixed?: Date): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (fixed) return;
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(update, MINUTE_MS - current % MINUTE_MS);
    }
    update();
    window.addEventListener("focus", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [fixed]);
  return fixed?.getTime() ?? now;
}
