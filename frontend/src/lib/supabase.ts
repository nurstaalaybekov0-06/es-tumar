import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { supabaseConfig } from "./session";

/**
 * Supabase — только для входа семьи (ТЗ 4.1); данные идут через наш API.
 * Без `VITE_SUPABASE_URL` / ключа вход недоступен — страницы показывают понятную ошибку.
 */
let client: SupabaseClient | null | undefined;

export function getSupabase(): SupabaseClient | null {
  if (client === undefined) {
    const config = supabaseConfig();
    client = config
      ? createClient(config.url, config.key, {
          auth: {
            storageKey: config.storageKey,
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: (url, params) => {
              const signup = url.pathname === "/auth/login" && params.type === "signup" &&
                new URLSearchParams(url.hash.slice(1)).get("access_token") === params.access_token;
              const recovery = params.type === "recovery" && recoveryToken(url) === params.access_token;
              if (!params.access_token || (!signup && !recovery)) return false;
              // SDK уже прочитал параметры. Убираем токены из этой записи истории до завершения входа.
              url.hash = "";
              window.history.replaceState(window.history.state, "", url);
              return true;
            },
          },
        })
      : null;
  }
  return client;
}

export function recoveryToken({ pathname, search, hash }: Pick<URL, "pathname" | "search" | "hash">): string | null {
  if (pathname !== "/auth/reset" || new URLSearchParams(search).get("mode") !== "update") return null;
  const params = new URLSearchParams(hash.slice(1));
  return params.get("type") === "recovery" ? params.get("access_token") : null;
}

/** Только для тестов: подменить клиент (или «не настроен» — `null`). */
export function setSupabaseForTests(value: SupabaseClient | null | undefined): void {
  client = value;
}
