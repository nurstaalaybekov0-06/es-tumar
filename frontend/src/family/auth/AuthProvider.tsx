import type { Session } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { setFamilyAuth } from "@/api/client";
import { loginPath } from "@/lib/returnTo";
import { getSupabase, recoveryToken } from "@/lib/supabase";

import { meQuery } from "../queries";
import { AuthContext } from "./authContext";

interface ActiveSession {
  session: Session;
  controller: AbortController;
}

interface SessionState {
  loading: boolean;
  session: Session | null;
  sessionSignal?: AbortSignal;
  recovering: boolean;
}

/** Сессия семьи и время жизни запросов и кеша кабинета. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const callbackToken = useRef(recoveryToken(location));
  const supabase = getSupabase();
  const here = useRef("");
  const current = useRef<ActiveSession | null>(null);
  const signingOut = useRef<Promise<void> | null>(null);
  const [state, setState] = useState<SessionState>({
    loading: supabase !== null,
    session: null,
    recovering: false,
  });

  useEffect(() => {
    here.current = location.pathname.startsWith("/auth/")
      ? new URLSearchParams(location.search).get("next") ?? ""
      : location.pathname + location.search + location.hash;
  }, [location]);

  const clearSession = useCallback(() => {
    current.current?.controller.abort();
    current.current = null;
    queryClient.clear();
  }, [queryClient]);

  const finishRecovery = useCallback(() => {
    setState((previous) => ({ ...previous, recovering: false }));
  }, []);

  const endSession = useCallback((destination: string) => {
    if (signingOut.current) return signingOut.current;
    clearSession();
    setState({ loading: true, session: null, recovering: false });
    const showLogin = () => setState({ loading: false, session: null, recovering: false });
    const task = Promise.resolve()
      .then(async () => {
        if (destination !== "/") void navigate(destination, { replace: true });
        await supabase?.auth.signOut({ scope: "local" });
        // Сохраняем заглушку до ухода из кабинета, иначе guard начнёт свой переход.
        if (destination === "/") await navigate(destination, { replace: true });
        else showLogin();
      })
      .catch(() => {
        if (destination === "/") void navigate(loginPath(), { replace: true });
        showLogin();
      })
      .finally(() => {
        signingOut.current = null;
      });
    signingOut.current = task;
    return task;
  }, [clearSession, navigate, supabase]);

  const signOut = useCallback(() => endSession("/"), [endSession]);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    let unsubscribe: (() => void) | undefined;

    setFamilyAuth(async () => {
      const signal = current.current?.controller.signal;
      if (!signal) return null;
      const { data } = await supabase.auth.getSession();
      signal.throwIfAborted();
      const token = data.session?.access_token;
      if (!token || data.session?.user.id !== current.current?.session.user.id) return null;
      return {
        token,
        sessionSignal: signal,
        onUnauthorized: () => {
          if (signal.aborted || current.current?.session.access_token !== token) return;
          void endSession(loginPath(here.current));
        },
      };
    });

    // INITIAL_SESSION приходит после обработки ссылки SDK. Обычной сохранённой
    // сессии недостаточно, чтобы показать форму восстановления пароля.
    void supabase.auth.initialize().then(({ error }) => {
      if (!active) return;
      let pendingRecovery = error ? null : callbackToken.current;
      callbackToken.current = null;
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!active || signingOut.current) return;
        const previous = current.current;
        const sameUser = !!session && previous?.session.user.id === session.user.id;
        if (!sameUser && previous) clearSession();
        const controller = session ? (sameUser ? previous.controller : new AbortController()) : undefined;
        current.current = session && controller ? { session, controller } : null;
        const recovered = !!pendingRecovery && pendingRecovery === session?.access_token;
        pendingRecovery = null;
        setState((previousState) => ({
          loading: false,
          session,
          sessionSignal: controller?.signal,
          recovering: recovered || (sameUser && previousState.recovering),
        }));
      });
      unsubscribe = () => data.subscription.unsubscribe();
    }).catch(() => {
      if (active) setState({ loading: false, session: null, recovering: false });
    });

    return () => {
      active = false;
      unsubscribe?.();
      setFamilyAuth(null);
      if (current.current) clearSession();
    };
  }, [clearSession, endSession, supabase]);

  const { sessionSignal, recovering } = state;
  useEffect(() => {
    // Первый GET создаёт профиль из метаданных регистрации (ТЗ 10.2).
    if (sessionSignal && !recovering) void queryClient.prefetchQuery(meQuery);
  }, [queryClient, recovering, sessionSignal]);

  return (
    <AuthContext value={{ configured: supabase !== null, ...state, signOut, finishRecovery }}>
      {children}
    </AuthContext>
  );
}
