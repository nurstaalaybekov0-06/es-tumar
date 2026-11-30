/** Возврат после входа (`?next=`): только внутренние пути приложения — защита от открытого редиректа. */
export const DEFAULT_FAMILY_PATH = "/family";

export function safeReturnTo(value: string | null | undefined, fallback: string = DEFAULT_FAMILY_PATH): string {
  if (!value) return fallback;
  let path: string;
  try {
    path = decodeURIComponent(value).trim();
  } catch {
    return fallback;
  }
  // Только «/путь»: не «//host», не «/\host», без схемы и управляющих символов.
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return fallback;
  if ([...path].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return fallback;
  if (/^\/+[a-z][a-z0-9+.-]*:/i.test(path)) return fallback;
  if (path === "/auth" || path.startsWith("/auth/")) return fallback; // не возвращаем на сам вход
  try {
    const parsed = new URL(path, "https://es.invalid");
    if (parsed.origin !== "https://es.invalid") return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function loginPath(returnTo?: string): string {
  const next = safeReturnTo(returnTo, "");
  return next ? `/auth/login?next=${encodeURIComponent(next)}` : "/auth/login";
}
