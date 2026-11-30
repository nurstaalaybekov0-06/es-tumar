import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { webManifest } from "./manifest";

describe("веб-манифест PWA (ТЗ 14.2)", () => {
  it("обязательные поля", () => {
    expect(webManifest).toMatchObject({
      name: "Эс",
      short_name: "Эс",
      start_url: "/",
      scope: "/",
      display: "standalone",
      orientation: "portrait",
      lang: "ru",
    });
    expect(webManifest.theme_color).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("иконки 192, 512 и maskable с заявленными размерами лежат в public/", () => {
    expect(webManifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ sizes: "192x192", type: "image/png" }),
      expect.objectContaining({ sizes: "512x512", type: "image/png" }),
      expect.objectContaining({ sizes: "512x512", type: "image/png", purpose: "maskable" }),
    ]));
    for (const icon of webManifest.icons) {
      const png = readFileSync(resolve(import.meta.dirname, "../../public", icon.src.replace(/^\//, "")));
      expect(png.toString("ascii", 12, 16), icon.src).toBe("IHDR");
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      expect(`${width}x${height}`, icon.src).toBe(icon.sizes);
    }
  });
});
