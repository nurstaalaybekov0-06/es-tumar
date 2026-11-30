import { defineConfig, minimal2023Preset } from "@vite-pwa/assets-generator/config";

// npm run gen:icons — иконки PWA из public/icons/logo.svg (192, 512, maskable, apple-touch-icon, favicon).
export default defineConfig({
  headLinkOptions: { preset: "2023" },
  preset: minimal2023Preset,
  images: ["public/icons/logo.svg"],
});
