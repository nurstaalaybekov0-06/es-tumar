import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { webManifest } from "./manifest";

describe("веб-манифест PWA (ТЗ 14.2)", () => {
  it("обязательные поля", () => {
    expect(webManifest).toMatchObject({
      name: "Эс",
      short_name: "Эс",
      start_url: "/",
      display: "standalone",
      orientation: "portrait",
    });
    expect(webManifest.theme_color).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("иконки 192, 512 и maskable, файлы лежат в public/", () => {
    const sizes = webManifest.icons.map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(webManifest.icons.some((i) => "purpose" in i && i.purpose === "maskable")).toBe(true);
    for (const icon of webManifest.icons) {
      expect(existsSync(resolve(import.meta.dirname, "../../public", icon.src.replace(/^\//, ""))), icon.src).toBe(true);
    }
  });
});
