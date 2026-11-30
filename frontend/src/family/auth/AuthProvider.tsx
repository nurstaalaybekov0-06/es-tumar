import type { Session } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { setFamilyAuth } from "@/api/client";
import { loginPath } from "@/lib/returnTo";
import { getSupabase } from "@/lib/supabase";

import { AuthContext, type AuthState } from "./authContext";

/** Сессия семьи (Supabase Auth) и подключение JWT к API; 401 → выход и вход с возвратом. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = getSupabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const here = useRef(location.pathname + location.search);
  useEffect(() => {
    here.current = location.pathname + location.search;
  }, [location.pathname, location.search]);
  const [state, setState] = useState<{ loading: boolean; session: Session | null }>({
    loading: supabase !== null,
    session: null,
  });

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setState({ loading: false, session: data.session });
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setState({ loading: false, session });
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [supabase]);

  const signOut = useCallback(async () => {
    queryClient.clear(); // данные подопечных не остаются в памяти после выхода
    await supabase?.auth.signOut({ scope: "local" });
    setState({ loading: false, session: null });
  }, [queryClient, supabase]);

  const handlingUnauthorized = useRef(false);
  useEffect(() => {
    setFamilyAuth({
      getAccessToken: async () => (await supabase?.auth.getSession())?.data.session?.access_token ?? null,
      onUnauthorized: () => {
        if (handlingUnauthorized.current) return;
        handlingUnauthorized.current = true;
        const returnTo = here.current;
        void signOut().finally(() => {
          handlingUnauthorized.current = false;
          navigate(loginPath(returnTo), { replace: true });
        });
      },
    });
    return () => setFamilyAuth(null);
  }, [navigate, signOut, supabase]);

  const value = useMemo<AuthState>(
    () => ({ configured: supabase !== null, loading: state.loading, session: state.session, signOut }),
    [signOut, state.loading, state.session, supabase],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}
