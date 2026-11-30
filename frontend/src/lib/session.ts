/**
 * Признаки того, чьё это устройство (ТЗ 7.1, «умный редирект»).
 * Полное хранение токена устройства (localStorage + IndexedDB) — задача 2.7, сессия Supabase — 2.5;
 * здесь только синхронные проверки, которые нужны до первого рендера.
 */
export const DEVICE_TOKEN_KEY = "es.deviceToken";

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasDeviceToken(storage: Storage | null = safeStorage()): boolean {
  try {
    return isNonEmptyString(storage?.getItem(DEVICE_TOKEN_KEY));
  } catch {
    return false;
  }
}

export function hasFamilySession(storage: Storage | null = safeStorage()): boolean {
  if (!storage) return false;
  try {
    const { hostname, protocol } = new URL(import.meta.env.VITE_SUPABASE_URL);
    if (protocol !== "https:" && protocol !== "http:") return false;
    // Ключ по умолчанию в supabase-js привязан к первому сегменту имени хоста.
    const projectRef = hostname.split(".")[0];
    const value = storage.getItem(`sb-${projectRef}-auth-token`);
    if (!value) return false;
    const session: unknown = JSON.parse(value);
    // Истёкший access token может быть обновлён при входе в кабинет семьи.
    return (
      typeof session === "object" &&
      session !== null &&
      "access_token" in session && isNonEmptyString(session.access_token) &&
      "refresh_token" in session && isNonEmptyString(session.refresh_token) &&
      "expires_at" in session && Number.isFinite(session.expires_at)
    );
  } catch {
    return false;
  }
}

export type HomeTarget = "/app" | "/family" | null;

/**
 * Куда вести с `/`: телефон пожилого важнее сессии семьи (если есть оба — `/app`, кабинет открывается
 * напрямую по `/family`); иначе лендинг (`null`).
 */
export function resolveHomeRedirect(state: { hasDeviceToken: boolean; hasFamilySession: boolean }): HomeTarget {
  if (state.hasDeviceToken) return "/app";
  if (state.hasFamilySession) return "/family";
  return null;
}
