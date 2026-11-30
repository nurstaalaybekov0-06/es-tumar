import { useLayoutEffect } from "react";
import { Outlet } from "react-router";

import { i18n, initialLanguage } from "@/i18n";

import { AuthProvider } from "./auth/AuthProvider";

/** Корень разделов семьи (вход, приглашение, кабинет): отдельный чанк вместе с supabase-js. */
export function FamilyRoot() {
  useLayoutEffect(() => {
    const language = initialLanguage([]);
    if (i18n.language !== language) void i18n.changeLanguage(language);
  }, []);
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}
