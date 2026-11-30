/** Возврат после входа (`?next=`): только внутренние пути приложения — защита от открытого редиректа. */
export const DEFAULT_FAMILY_PATH = "/family";

export function safeReturnTo(value: string | null | undefined, fallback: string = DEFAULT_FAMILY_PATH): string {
  if (!value) return fallback;
  try {
    // URLSearchParams уже декодирует next. Сохраняем кодирование параметров вложенного URL.
    const path = value.startsWith("/") ? value : decodeURIComponent(value);
    if (!isLocalPath(path.split(/[?#]/, 1)[0] ?? "")) return fallback;
    const parsed = new URL(path, "https://es.invalid");
    if (parsed.origin !== "https://es.invalid" || !isLocalPath(parsed.pathname)) return fallback;
    const decoded = decodeURIComponent(parsed.pathname);
    if (!isLocalPath(decoded) || decoded.includes("?") || decoded.includes("#")) return fallback;
    if (parsed.pathname.split("/").length !== decoded.split("/").length) return fallback;
    if (/^\/auth(?:\/|$)/i.test(decoded)) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

function isLocalPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") &&
    !/^\/[a-z][a-z0-9+.-]*:/i.test(path) &&
    !Array.from(path).some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
}

export function loginPath(returnTo?: string): string {
  const next = safeReturnTo(returnTo, "");
  return next ? `/auth/login?next=${encodeURIComponent(next)}` : "/auth/login";
}
