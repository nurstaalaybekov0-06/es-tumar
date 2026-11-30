/**
 * Признаки того, чьё это устройство (ТЗ 7.1, «умный редирект»).
 * Полное хранение токена устройства (localStorage + IndexedDB) — задача 2.7, сессия Supabase — 2.5;
 * здесь только синхронные проверки, которые нужны до первого рендера.
 */
export const DEVICE_TOKEN_KEY = "es.deviceToken";

/** supabase-js хранит сессию в localStorage под ключом `sb-<project-ref>-auth-token`. */
const SUPABASE_SESSION_KEY = /^sb-[a-z0-9-]+-auth-token$/i;

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function hasDeviceToken(storage: Storage | null = safeStorage()): boolean {
  const token = storage?.getItem(DEVICE_TOKEN_KEY);
  return typeof token === "string" && token.trim().length > 0;
}

export function hasFamilySession(storage: Storage | null = safeStorage()): boolean {
  if (!storage) return false;
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !SUPABASE_SESSION_KEY.test(key)) continue;
    const value = storage.getItem(key);
    if (value && value !== "null") return true;
  }
  return false;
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
