import { replace, type RouteObject } from "react-router";

import { hasDeviceToken, hasFamilySession, resolveHomeRedirect } from "@/lib/session";
import { Landing } from "@/public/Landing";
import { Privacy } from "@/public/Privacy";

import { NotFound } from "./NotFound";
import { GuestTestPage } from "./pages";
import { Placeholder } from "./Placeholder";
import { RootLayout } from "./RootLayout";

/** Умный редирект `/` до рендера (ТЗ 7.1): без мигания лендинга на телефоне пожилого. */
export function homeLoader() {
  const target = resolveHomeRedirect({ hasDeviceToken: hasDeviceToken(), hasFamilySession: hasFamilySession() });
  return target ? replace(target) : null;
}

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    children: [
      { path: "/", loader: homeLoader, element: <Landing /> },
      { path: "/privacy", element: <Privacy /> },
      // Разделы следующих фаз: /auth/* и /family/* — 2.5, /app/* — 2.7.
      {
        path: "/test",
        element: <GuestTestPage />,
      },
      { path: "/auth/*", element: <Placeholder /> },
      { path: "/app/*", element: <Placeholder /> },
      { path: "/family/*", element: <Placeholder /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
