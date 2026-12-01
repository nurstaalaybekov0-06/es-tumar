import { useEffect, useState } from "react";

/** Экран с одним сроком действия монтируется заново для каждого кода или приглашения. */
export function useExpired(deadline: number) {
  const [expired, setExpired] = useState(() => Date.now() >= deadline);
  useEffect(() => {
    if (expired) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline, expired]);
  return expired;
}
