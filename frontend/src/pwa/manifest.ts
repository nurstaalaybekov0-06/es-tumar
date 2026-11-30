import type { ManifestOptions } from "vite-plugin-pwa";

/** Веб-манифест PWA (ТЗ 14.2). Используется в vite.config.ts и в тестах. */
export const THEME_COLOR = "#1B5E20";
export const BACKGROUND_COLOR = "#FFFFFF";

export const webManifest: Partial<ManifestOptions> & { icons: ManifestOptions["icons"] } = {
  name: "Эс",
  short_name: "Эс",
  description: "Эс помогает заметить изменения памяти и вовремя показать человека врачу",
  lang: "ru",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "portrait",
  theme_color: THEME_COLOR,
  background_color: BACKGROUND_COLOR,
  icons: [
    { src: "/icons/pwa-192x192.png", sizes: "192x192", type: "image/png" },
    { src: "/icons/pwa-512x512.png", sizes: "512x512", type: "image/png" },
    { src: "/icons/maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};
