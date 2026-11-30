import type { Session } from "@supabase/supabase-js";
import { createContext, useContext } from "react";

export interface AuthState {
  /** Supabase настроен (есть URL и ключ). */
  configured: boolean;
  loading: boolean;
  session: Session | null;
  sessionSignal?: AbortSignal;
  recovering: boolean;
  finishRecovery: () => void;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth outside AuthProvider");
  return value;
}
