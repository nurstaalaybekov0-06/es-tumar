import { replace, type RouteObject } from "react-router";

import { hasDeviceToken, hasFamilySession, resolveHomeRedirect } from "@/lib/session";
import { Landing } from "@/public/Landing";
import { Privacy } from "@/public/Privacy";

import { NotFound } from "./NotFound";
import { GuestTestPage, RouteLoading } from "./pages";
import { RootLayout } from "./RootLayout";

/** Умный редирект `/` до рендера (ТЗ 7.1): без мигания лендинга на телефоне пожилого. */
export async function homeLoader() {
  const hasToken = hasDeviceToken() || Boolean(await import("@/lib/deviceToken").then(({ deviceToken }) => deviceToken.restore()));
  const target = resolveHomeRedirect({ hasDeviceToken: hasToken, hasFamilySession: hasFamilySession() });
  return target ? replace(target) : null;
}

// Разделы семьи — отдельные чанки: supabase-js не попадает в лендинг и тест часов.
const family = {
  root: () => import("@/family/FamilyRoot").then((m) => ({ Component: m.FamilyRoot })),
  guarded: (load: () => Promise<{ Component: React.ComponentType }>) => async () => {
    const [{ RequireFamilyAuth }, { Component: Page }] = await Promise.all([
      import("@/family/auth/RequireFamilyAuth"),
      load(),
    ]);
    return {
      Component: () => (
        <RequireFamilyAuth>
          <Page />
        </RequireFamilyAuth>
      ),
    };
  },
};

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    HydrateFallback: RouteLoading,
    children: [
      { path: "/", loader: homeLoader, element: <Landing /> },
      { path: "/privacy", element: <Privacy /> },
      { path: "/test", element: <GuestTestPage /> },
      // Страница нашедшего — отдельный лёгкий чанк: открывается у незнакомого человека на мобильном интернете.
      { path: "/found/:token", lazy: () => import("@/public/found/FoundPage").then((m) => ({ Component: m.FoundPage })) },
      {
        lazy: family.root,
        children: [
          { path: "/auth/login", lazy: () => import("@/family/auth/LoginPage").then((m) => ({ Component: m.LoginPage })) },
          { path: "/auth/register", lazy: () => import("@/family/auth/RegisterPage").then((m) => ({ Component: m.RegisterPage })) },
          { path: "/auth/reset", lazy: () => import("@/family/auth/ResetPage").then((m) => ({ Component: m.ResetPage })) },
          {
            path: "/invite/:token",
            lazy: family.guarded(() => import("@/family/InvitePage").then((m) => ({ Component: m.InvitePage }))),
          },
          {
            path: "/family",
            lazy: family.guarded(() => import("@/family/FamilyLayout").then((m) => ({ Component: m.FamilyLayout }))),
            children: [
              { index: true, lazy: () => import("@/family/RecipientsPage").then((m) => ({ Component: m.RecipientsPage })) },
              { path: "account", lazy: () => import("@/family/AccountPage").then((m) => ({ Component: m.AccountPage })) },
              { path: "new", lazy: () => import("@/family/recipient/WizardPage").then((m) => ({ Component: m.WizardPage })) },
              {
                path: ":rid",
                lazy: () => import("@/family/recipient/RecipientLayout").then((m) => ({ Component: m.RecipientLayout })),
                children: [
                  { index: true, lazy: () => import("@/family/recipient/OverviewPage").then((m) => ({ Component: m.OverviewPage })) },
                  { path: "overview", loader: ({ params }) => replace(`/family/${params.rid}`) },
                  { path: "tests", lazy: () => import("@/family/recipient/TestsPage").then((m) => ({ Component: m.TestsPage })) },
                  {
                    path: "tests/clock/:id",
                    lazy: () => import("@/family/recipient/ClockTestPage").then((m) => ({ Component: m.ClockTestPage })),
                  },
                  { path: "games", lazy: () => import("@/family/recipient/GamesPage").then((m) => ({ Component: m.GamesPage })) },
                  { path: "alerts", lazy: () => import("@/family/recipient/AlertsPage").then((m) => ({ Component: m.AlertsPage })) },
                  {
                    path: "observations",
                    lazy: () => import("@/family/observations/ObservationsPage").then((m) => ({ Component: m.ObservationsPage })),
                  },
                  {
                    path: "next-steps",
                    lazy: () => import("@/family/observations/NextStepsPage").then((m) => ({ Component: m.NextStepsPage })),
                  },
                  {
                    path: "reminders",
                    lazy: () => import("@/family/reminders/RemindersPage").then((m) => ({ Component: m.RemindersPage })),
                  },
                  {
                    path: "messages",
                    lazy: () => import("@/family/messages/MessagesPage").then((m) => ({ Component: m.MessagesPage })),
                  },
                  {
                    path: "relatives",
                    lazy: () => import("@/family/relatives/RelativesPage").then((m) => ({ Component: m.RelativesPage })),
                  },
                  { path: "card", lazy: () => import("@/family/card/CardPage").then((m) => ({ Component: m.CardPage })) },
                  { path: "safety", lazy: () => import("@/family/safety/SafetyPage").then((m) => ({ Component: m.SafetyPage })) },
                  {
                    path: "settings",
                    lazy: () => import("@/family/recipient/SettingsPage").then((m) => ({ Component: m.SettingsPage })),
                  },
                  { path: "*", lazy: () => import("@/family/FamilySoon").then((m) => ({ Component: m.FamilySoon })) },
                ],
              },
              { path: "*", lazy: () => import("@/family/FamilySoon").then((m) => ({ Component: m.FamilySoon })) },
            ],
          },
        ],
      },
      // Телефон пожилого — отдельные чанки.
      {
        path: "/app",
        lazy: () => import("@/elder/ElderShell").then((m) => ({ Component: m.ElderShell })),
        children: [
          { path: "pair", lazy: () => import("@/elder/PairPage").then((m) => ({ Component: m.PairPage })) },
          {
            lazy: () => import("@/elder/RequireDevice").then((m) => ({ Component: m.RequireDevice })),
            children: [
              { index: true, lazy: () => import("@/elder/ElderHome").then((m) => ({ Component: m.ElderHome })) },
              { path: "setup", lazy: () => import("@/elder/setup/SetupPage").then((m) => ({ Component: m.SetupPage })) },
              { path: "consent", lazy: () => import("@/elder/ConsentPage").then((m) => ({ Component: m.ConsentPage })) },
              { path: "practice", lazy: () => import("@/elder/session/PracticePage").then((m) => ({ Component: m.PracticePage })) },
              { path: "check", lazy: () => import("@/elder/session/CheckPage").then((m) => ({ Component: m.CheckPage })) },
              { path: "reminder/:eventId", lazy: () => import("@/elder/reminders/ReminderPage").then((m) => ({ Component: m.ReminderPage })) },
              { path: "today", lazy: () => import("@/elder/reminders/TodayPage").then((m) => ({ Component: m.TodayPage })) },
              { path: "help", lazy: () => import("@/features/safety/HelpPage").then((m) => ({ Component: m.HelpPage })) },
              { path: "call", lazy: () => import("@/features/safety/CallPage").then((m) => ({ Component: m.CallPage })) },
              { path: "home-info", lazy: () => import("@/features/safety/HomeInfoPage").then((m) => ({ Component: m.HomeInfoPage })) },
              { path: "*", lazy: () => import("@/elder/ElderSoon").then((m) => ({ Component: m.ElderSoon })) },
            ],
          },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
];
