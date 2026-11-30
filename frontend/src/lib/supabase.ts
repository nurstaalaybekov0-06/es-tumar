import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Supabase — только для входа семьи (ТЗ 4.1); данные идут через наш API.
 * Без `VITE_SUPABASE_URL` / ключа вход недоступен — страницы показывают понятную ошибку.
 */
let client: SupabaseClient | null | undefined;

export function supabaseConfig(env: ImportMetaEnv = import.meta.env): { url: string; key: string } | null {
  const url = (env.VITE_SUPABASE_URL ?? "").trim();
  const key = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
  if (!url || !key || url.includes("<ref>")) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? { url, key } : null;
  } catch {
    return null;
  }
}

export function getSupabase(): SupabaseClient | null {
  if (client === undefined) {
    const config = supabaseConfig();
    client = config
      ? createClient(config.url, config.key, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
        })
      : null;
  }
  return client;
}

/** Только для тестов: подменить клиент (или «не настроен» — `null`). */
export function setSupabaseForTests(value: SupabaseClient | null | undefined): void {
  client = value;
}
