import { Outlet } from "react-router";

import { AuthProvider } from "./auth/AuthProvider";

/** Корень разделов семьи (вход, приглашение, кабинет): отдельный чанк вместе с supabase-js. */
export function FamilyRoot() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}
