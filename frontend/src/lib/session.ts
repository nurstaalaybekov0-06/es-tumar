/**
 * Признаки того, чьё это устройство (ТЗ 7.1, «умный редирект»).
 * Полное хранение токена устройства (localStorage + IndexedDB) — задача 2.7, сессия Supabase — 2.5;
 * здесь только синхронные проверки, которые нужны до первого рендера.
 */
export const DEVICE_TOKEN_KEY = "es.deviceToken";
export const CLEARED_DEVICE_TOKEN = "!";

export function supabaseConfig(env: ImportMetaEnv = import.meta.env) {
  const url = (env.VITE_SUPABASE_URL ?? "").trim();
  const key = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (!url || !key || url.includes("<ref>")) return null;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return null;
    // Ключ Supabase по умолчанию привязан к первому сегменту имени хоста.
    return { url, key, storageKey: `sb-${hostname.split(".")[0]}-auth-token` };
  } catch {
    return null;
  }
}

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
    const token = storage?.getItem(DEVICE_TOKEN_KEY);
    return token !== CLEARED_DEVICE_TOKEN && isNonEmptyString(token);
  } catch {
    return false;
  }
}

export function hasFamilySession(storage: Storage | null = safeStorage()): boolean {
  const config = supabaseConfig();
  if (!storage || !config) return false;
  try {
    const value = storage.getItem(config.storageKey);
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
